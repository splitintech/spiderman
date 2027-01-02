import assert from "node:assert/strict";
import { test } from "node:test";
import { Engine, SyncCoordinator } from "@splitin/spiderman-core";
import {
  IMessageProvider,
  imessageSyncSource,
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
      { guid: "inbound", dateCreated: 2000, isFromMe: false },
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
    assert.deepEqual(await engine.events("bob"), []);
  } finally {
    await store.close();
  }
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
