import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "@splitin/spiderman-server";
import { Engine, SyncCoordinator } from "@splitin/spiderman-core";
import {
  IMessageProvider,
  imessageSyncSource,
  matrixSyncSource,
  MatrixMessagesProvider,
} from "@splitin/spiderman-providers";
import { SqliteStore } from "@splitin/spiderman-store-sqlite";
import { EncryptedVault } from "@splitin/spiderman-vault";

const origin = "https://fixture.example.test";

test("BlueBubbles sync binds an explicitly selected chat and deduplicates after a scheduler restart", async () => {
  const store = new SqliteStore(":memory:");
  let now = 1000000;
  const chatGuid = "iMessage;-;fixture";
  const requests = [];
  const rows = [{ guid: "existing", dateCreated: 1000, isFromMe: false }];
  const provider = new IMessageProvider([origin], async (url, init) => {
    if (new URL(url).pathname === "/api/v1/server/info")
      return Response.json({
        data: { os_version: "fixture", server_version: "1.9.12" },
      });
    const query = JSON.parse(init.body);
    requests.push(query);
    const ordered = query.sort === "DESC" ? [...rows].reverse() : rows;
    return Response.json({
      data: ordered
        .filter((row) => row.dateCreated > (query.after ?? 0))
        .slice(query.offset, query.offset + query.limit),
    });
  });
  const engine = new Engine(
    store,
    new EncryptedVault(store, Buffer.alloc(32, 7), () => now),
    () => now,
  ).register(provider);
  try {
    const connection = await engine.connect(
      "alice",
      "imessage",
      { endpoint: origin, password: "fixture" },
      [chatGuid],
    );
    let sync = new SyncCoordinator(engine).register(imessageSyncSource());
    await assert.rejects(
      sync.create("alice", {
        connectionId: connection.id,
        source: "imessage.incoming",
        resource: "iMessage;-;unselected",
      }),
      /resource_denied/,
    );
    await sync.create("alice", {
      connectionId: connection.id,
      source: "imessage.incoming",
      resource: chatGuid,
      intervalSeconds: 30,
    });
    async function poll() {
      await sync.tick();
      await engine.runOnce();
      now += 1000;
      await sync.tick();
    }
    await poll();
    assert.equal((await engine.events("alice")).length, 0);
    assert.equal(requests[0].sort, "DESC");
    assert.equal(requests[0].chatGuid, chatGuid);
    rows.push(
      {
        guid: "inbound",
        dateCreated: 2000,
        isFromMe: false,
        text: "A reviewed fixture",
        handle: {
          address: "person@example.test",
          service: "iMessage",
          rowId: 8,
        },
        attachments: [
          {
            guid: "att",
            mimeType: "image/png",
            transferName: "drawing.png",
            totalBytes: 25,
            filename: "/private/fixture",
          },
        ],
      },
      { guid: "outbound", dateCreated: 2001, isFromMe: true },
    );
    now += 30000;
    sync = new SyncCoordinator(engine).register(imessageSyncSource());
    await poll();
    now += 30000;
    await poll();
    assert.deepEqual(
      (await engine.events("alice")).map(({ sourceId }) => sourceId),
      ["inbound"],
    );
    const content = await engine.eventContent(
      "alice",
      (await engine.events("alice"))[0].id,
    );
    assert.equal(content.text, "A reviewed fixture");
    assert.deepEqual(content.handle, {
      address: "person@example.test",
      service: "iMessage",
    });
    assert.deepEqual(content.attachments, [
      {
        guid: "att",
        mimeType: "image/png",
        transferName: "drawing.png",
        totalBytes: 25,
      },
    ]);
    assert.deepEqual(requests[1].with, ["handle", "chats", "attachments"]);
    assert.deepEqual(await engine.events("bob"), []);
  } finally {
    await store.close();
  }
});

test("Matrix stages reviewed RCS/MMS media and resumes room polling with a durable gap marker", async () => {
  const owner = "@alice:fixture.test",
    room = "!selected:fixture.test",
    deviceId = "fixture-device";
  const calls = [];
  const p = new MatrixMessagesProvider([origin], async (url, init) => {
    const endpoint = new URL(url);
    calls.push({ endpoint, init });
    if (endpoint.pathname.endsWith("/whoami"))
      return Response.json({ user_id: owner, device_id: deviceId });
    if (endpoint.pathname.includes("/state/"))
      return Response.json({ membership: "join" });
    if (endpoint.pathname.endsWith("/upload"))
      return Response.json({
        content_uri: "mxc://fixture.test/approved-media",
      });
    if (endpoint.pathname.includes("/send/"))
      return Response.json({ event_id: "$media-sent" });
    return Response.json({
      next_batch: "next",
      rooms: {
        join: {
          [room]: {
            timeline: {
              limited: true,
              prev_batch: "more-history",
              events: [
                {
                  event_id: "$mine",
                  type: "m.room.message",
                  sender: owner,
                  content: { body: "echo" },
                },
                {
                  event_id: "$theirs",
                  type: "m.room.message",
                  sender: "@bob:fixture.test",
                  content: {
                    msgtype: "m.image",
                    url: "mxc://fixture.test/latest",
                  },
                },
              ],
            },
          },
        },
      },
    });
  });
  const credentials = {
    endpoint: origin,
    deviceId,
    mediaEnabled: true,
    accessToken: "fixture",
    rooms: { [room]: { owner, transport: "mms" } },
  };
  const ctx = {
    credentials,
    actionId: "reviewed-action",
    connection: { accountId: owner },
    signal: AbortSignal.timeout(5000),
  };
  const input = {
    recipient: room,
    transport: "mms",
    filename: "fixture.png",
    contentType: "image/png",
    contentBase64: "YQ==",
  };
  await assert.rejects(
    p.execute("message.media", { ...input, transport: "sms" }, ctx),
  );
  const sent = await p.execute("message.media", input, ctx);
  assert.equal(sent.data.matrixEventId, "$media-sent");
  assert.equal(sent.data.delivery, "bridge_accepted_not_carrier_verified");
  const upload = calls.find(({ endpoint }) =>
    endpoint.pathname.endsWith("/upload"),
  );
  assert.deepEqual(Buffer.from(upload.init.body), Buffer.from("a"));
  const wire = calls.find(({ endpoint }) =>
    endpoint.pathname.endsWith("/send/m.room.message/reviewed-action"),
  );
  assert.equal(
    JSON.parse(wire.init.body).url,
    "mxc://fixture.test/approved-media",
  );
  const source = matrixSyncSource();
  const first = await p.execute(
    "message.changes",
    source.request(room).input,
    ctx,
  );
  assert.deepEqual(source.parse(first.data, room).events, []);
  const resumed = await p.execute(
    "message.changes",
    source.request(room, { since: "before-restart" }).input,
    ctx,
  );
  const read = source.parse(resumed.data, room, { since: "before-restart" });
  assert.deepEqual(read.cursor, { since: "next" });
  assert.deepEqual(
    read.events.map((event) => event.type),
    ["sync.history_limited", "message.received"],
  );
  assert.equal(read.events[1].sourceId, "$theirs");
  assert.equal(
    calls.at(-1).endpoint.searchParams.get("since"),
    "before-restart",
  );
  assert.deepEqual(
    JSON.parse(calls.at(-1).endpoint.searchParams.get("filter")).room.rooms,
    [room],
  );
});

test("Matrix uses a verified Matrix device and live room membership and keeps carrier delivery separate", async () => {
  const owner = "@alice:fixture.test",
    room = "!selected:fixture.test";
  const deviceId = "approved-device";
  const requests = [];
  let membership = "join",
    currentDevice = deviceId;
  const p = new MatrixMessagesProvider([origin], async (url, init) => {
    const path = new URL(url).pathname;
    requests.push({ path, method: init.method });
    if (path.endsWith("/whoami"))
      return Response.json({ user_id: owner, device_id: currentDevice });
    if (path.includes("/state/m.room.member/"))
      return Response.json({ membership });
    if (path.includes("/send/"))
      return Response.json({ event_id: "$accepted" });
    return Response.json({ chunk: [] });
  });
  const credentials = {
    endpoint: origin,
    accessToken: "fixture",
    deviceId,
    rooms: { [room]: { owner, transport: "rcs" } },
  };
  assert.deepEqual(await p.verify(credentials), {
    accountId: owner,
    scopes: ["messages"],
  });
  const ctx = {
    connection: { accountId: owner },
    credentials,
    actionId: "runtime-action-id",
  };
  const send = { recipient: room, transport: "rcs", text: "test" };
  const accepted = await p.execute("message.send", send, ctx);
  assert.equal(accepted.data.delivery, "bridge_accepted_not_carrier_verified");
  assert.equal(accepted.providerId, "$accepted");
  currentDevice = "rotated-device";
  await assert.rejects(
    p.execute("message.send", send, ctx),
    /matrix_device_unverified/,
  );
  currentDevice = deviceId;
  membership = "leave";
  await assert.rejects(
    p.execute("message.history", { roomId: room }, ctx),
    /matrix_room_not_joined/,
  );
  assert.equal(requests.filter(({ method }) => method === "PUT").length, 1);
});

test("a bound Mac can move between enrolled relays and import only provider-confirmed incoming spool IDs", async () => {
  const next = "https://replacement.example.test",
    chat = "iMessage;+;owners",
    store = new SqliteStore(":memory:");
  let apple = "Owner@example.test";
  const adapter = new IMessageProvider([origin, next], async (url) => {
    const endpoint = new URL(url);
    if (endpoint.pathname === "/api/v1/server/info")
      return Response.json({
        data: {
          computer_id: "test-mac",
          detected_imessage: apple,
          server_version: "1.9.12",
        },
      });
    const id = endpoint.pathname.split("/").pop();
    if (id === "gone") return new Response(null, { status: 404 });
    assert.equal(endpoint.searchParams.get("with"), "chats,attachments");
    return Response.json({
      data: {
        guid: id,
        dateCreated: 10,
        isFromMe: id === "sent",
        chats: [{ guid: id === "other" ? "iMessage;-;elsewhere" : chat }],
        text: "Offline fixture",
        filePath: "/private/fixture",
      },
    });
  });
  const engine = new Engine(
    store,
    new EncryptedVault(store, Buffer.alloc(32, 9)),
  ).register(adapter);
  const credentials = {
    endpoint: origin,
    password: "fixture",
    deviceBinding: { computerId: "test-mac", account: "owner@example.test" },
  };
  try {
    const c = await engine.connect("owner", "imessage", credentials, [chat]);
    assert.ok(c.accountId.startsWith("bluebubbles:"));
    const app = createApp(engine, {
      authenticate: async (token) =>
        token === "agent" ? { owner: "owner", kind: "agent" } : token,
    });
    const importAction = (id, token = "owner") =>
      app.request("/v1/connections/" + c.id + "/imessage/spool/" + id, {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
      });
    const spool = async (ids, key) => {
      const a = await engine.submit("owner", {
        connectionId: c.id,
        operation: "message.spool",
        input: { chatGuid: chat, messageIds: ids },
        idempotencyKey: key,
      });
      await engine.runOnce();
      return engine.action("owner", a.id);
    };
    const first = await spool(["old", "old", "gone"], "spool-offline-one");
    assert.equal(first.state, "succeeded");
    assert.equal((await importAction(first.id, "agent")).status, 403);
    assert.equal((await importAction(first.id, "different")).status, 404);
    const result = await (await importAction(first.id)).json();
    assert.equal(result.eventIds.length, 1);
    assert.deepEqual(result.missingIds, ["gone"]);
    assert.deepEqual(await (await importAction(first.id)).json(), result);
    assert.deepEqual(await engine.eventContent("owner", result.eventIds[0]), {
      guid: "old",
      dateCreated: 10,
      isFromMe: false,
      text: "Offline fixture",
      chatGuid: chat,
    });
    for (const id of ["other", "sent"])
      assert.equal((await spool([id], "rejected-" + id)).state, "failed");
    const moved = await engine.reconnect(
      "owner",
      c.id,
      { ...credentials, endpoint: next },
      [chat],
      c.revision,
    );
    assert.equal(moved.accountId, c.accountId);
    assert.equal((await importAction(first.id)).status, 409);
    const after = await spool(["old"], "spool-after-move");
    assert.deepEqual(
      (await (await importAction(after.id)).json()).eventIds,
      result.eventIds,
    );
    assert.equal((await engine.events("owner")).length, 1);
    apple = "wrong@example.test";
    assert.equal((await spool(["old"], "account-changed")).state, "failed");
    await assert.rejects(
      engine.reconnect("owner", c.id, credentials, [chat], moved.revision),
      /relay_device_account_mismatch/,
    );
  } finally {
    await store.close();
  }
});
