import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { Engine } from "@splitin/spiderman-core";
import { SqliteStore } from "@splitin/spiderman-store-sqlite";
import { EncryptedVault } from "@splitin/spiderman-vault";
import {
  RcsBusinessProvider,
  WhatsAppBusinessProvider,
} from "@splitin/spiderman-providers";
import { createApp, WebhookIngress } from "@splitin/spiderman-server";

const bytes = Buffer.from("Independent synthetic attachment.\n");
const media = {
  filename: "fixture.txt",
  contentType: "text/plain",
  contentBase64: bytes.toString("base64"),
};
const credentials = { phoneNumberId: "123", accessToken: "local-fixture" };
const ctx = (c) => ({
  connection: { accountId: "123" },
  credentials: c,
  actionId: "d43ecb19".repeat(8),
  signal: AbortSignal.timeout(5_000),
});

test("reviewed WhatsApp media uploads, opens under the same sender and can be removed", async () => {
  const calls = [];
  const provider = new WhatsAppBusinessProvider("v27.0", async (url, init) => {
    const target = new URL(url);
    calls.push([target, init.method]);
    assert.equal(init.redirect, "error");
    if (target.hostname === "lookaside.fbsbx.com")
      return new Response(bytes, { headers: { "content-type": "text/plain" } });
    if (target.pathname === "/v27.0/123/media") {
      assert.equal(init.body.get("messaging_product"), "whatsapp");
      const file = init.body.get("file");
      assert.equal(file.name, "fixture.txt");
      assert.equal(file.type, "text/plain");
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
      return Response.json({ id: "456" });
    }
    assert.equal(target.pathname, "/v27.0/456");
    assert.equal(target.searchParams.get("phone_number_id"), "123");
    if (init.method === "DELETE") return Response.json({ success: true });
    return Response.json({
      id: "456",
      url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=456",
      file_size: bytes.length,
      mime_type: "text/plain",
      sha256: createHash("sha256").update(bytes).digest("base64"),
    });
  });
  const context = ctx(credentials);
  assert.equal(
    (await provider.execute("media.upload", media, context)).providerId,
    "456",
  );
  const download = await provider.execute(
    "media.download",
    { mediaId: "456" },
    context,
  );
  assert.equal(download.data.contentBase64, media.contentBase64);
  assert.equal(download.data.contentType, "text/plain");
  assert.equal(
    (await provider.execute("media.delete", { mediaId: "456" }, context)).data
      .deleted,
    true,
  );
  await assert.rejects(
    provider.execute(
      "media.upload",
      { ...media, contentBase64: "incomplete!" },
      context,
    ),
    /media_content_invalid/,
  );
  assert.equal(calls.length, 4);
});

test("RCS verifies the enrolled agent and sends reviewed media with a stable provider UUID", async () => {
  const c = {
    agentId: "agent@rbm.goog",
    brandId: "brand",
    accessToken: "local-fixture",
  };
  const messages = [];
  const provider = new RcsBusinessProvider(async (url, init) => {
    const u = new URL(url);
    if (u.hostname === "businesscommunications.googleapis.com")
      return Response.json({ name: "brands/brand/agents/agent@rbm.goog" });
    assert.equal(u.searchParams.get("agentId"), c.agentId);
    if (u.pathname === "/upload/v1/files") {
      assert.equal(init.body.type, "application/pdf");
      assert.deepEqual(Buffer.from(await init.body.arrayBuffer()), bytes);
      return Response.json({ name: "files/test" });
    }
    if (u.pathname.endsWith("/capabilities"))
      return new Response("", { status: 404 });
    messages.push({
      id: u.searchParams.get("messageId"),
      body: JSON.parse(init.body),
    });
    return Response.json({
      name:
        "phones/+12125550123/agentMessages/" + u.searchParams.get("messageId"),
    });
  });
  assert.equal(
    (await provider.verify(c)).accountId,
    "brands/brand/agents/agent@rbm.goog",
  );
  const context = ctx(c);
  const uploaded = await provider.execute(
    "media.upload",
    { contentBase64: media.contentBase64, contentType: "application/pdf" },
    context,
  );
  const input = { recipient: "+12125550123", fileName: uploaded.data.fileName };
  for (let i = 0; i < 2; i++) {
    const sent = await provider.execute("message.media", input, context);
    assert.equal(sent.data.delivery, "submitted");
  }
  assert.equal(messages[0].id, messages[1].id);
  assert.match(
    messages[0].id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  assert.deepEqual(messages[0].body, {
    contentMessage: { uploadedRbmFile: { fileName: "files/test" } },
  });
  assert.equal(
    (
      await provider.execute(
        "message.capability",
        { recipient: input.recipient },
        context,
      )
    ).data.reachable,
    false,
  );
});

test("RCS verification challenge and authenticated callbacks persist once in the enrolled account", async () => {
  const store = new SqliteStore(":memory:");
  try {
    const engine = new Engine(
      store,
      new EncryptedVault(store, Buffer.alloc(32, 2)),
    ).register(
      new RcsBusinessProvider(async () =>
        Response.json({ name: "brands/sample/agents/work@rbm.goog" }),
      ),
    );
    const connection = await engine.connect("operator", "rcs-business", {
      brandId: "sample",
      agentId: "work@rbm.goog",
      accessToken: "fixture",
    });
    const ingress = new WebhookIngress(engine, {
      origin: "https://broker.example.test",
    });
    const route = await ingress.create("operator", {
      connectionId: connection.id,
    });
    const app = createApp(engine, {
      authenticate: async () => "operator",
      webhookOrigin: "https://broker.example.test",
    });
    const path = new URL(route.url).pathname;
    const post = (value, headers = {}) =>
      app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(value),
      });
    const checked = await post({
      clientToken: route.verificationSecret,
      secret: "challenge-value",
    });
    assert.equal(checked.status, 200);
    assert.equal(await checked.text(), "challenge-value");
    const notice = {
      agentId: "work@rbm.goog",
      eventType: "DELIVERED",
      eventId: "e-1",
      messageId: "m-1",
      senderPhoneNumber: "+12125550123",
    };
    const send = (value) => {
      const payload = Buffer.from(JSON.stringify(value));
      return post(
        { message: { data: payload.toString("base64") } },
        {
          "X-Goog-Signature": createHmac("sha512", route.verificationSecret)
            .update(payload)
            .digest("base64"),
        },
      );
    };
    for (let i = 0; i < 2; i++) assert.equal((await send(notice)).status, 200);
    const [event] = await engine.events("operator");
    assert.equal((await engine.events("operator")).length, 1);
    assert.equal(event.type, "message.delivery");
    const eventData = await engine.eventContent("operator", event.id);
    assert.equal(eventData.delivery, "delivered");
    assert.equal(eventData.providerId, "phones/+12125550123/agentMessages/m-1");
    assert.equal((await engine.events("other")).length, 0);
    assert.ok(
      (await send({ ...notice, agentId: "other@rbm.goog" })).status >= 400,
    );
  } finally {
    await store.close();
  }
});

test("provider callbacks before completion and late redelivery resolve on the original WhatsApp action", async () => {
  const store = new SqliteStore(":memory:");
  let route, ingress;
  const statusNotice = async (status) => {
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "123" },
                statuses: [{ id: "wamid.fixture", status, timestamp: "100" }],
              },
            },
          ],
        },
      ],
    });
    const sig = createHmac("sha256", route.verificationSecret)
      .update(body)
      .digest("hex");
    return ingress.receive(
      route.id,
      new Request(route.url, {
        method: "POST",
        headers: { "x-hub-signature-256": "sha256=" + sig },
        body,
      }),
    );
  };
  try {
    const provider = new WhatsAppBusinessProvider(
      "v27.0",
      async (_url, init) => {
        if (init.method === "GET") return Response.json({ id: "123" });
        await statusNotice("delivered");
        return Response.json({ messages: [{ id: "wamid.fixture" }] });
      },
    );
    const engine = new Engine(
      store,
      new EncryptedVault(store, Buffer.alloc(32, 3)),
    ).register(provider);
    const connection = await engine.connect(
      "alice",
      "whatsapp-business",
      credentials,
    );
    ingress = new WebhookIngress(engine, {
      origin: "https://broker.example.test",
    });
    route = await ingress.create("alice", {
      connectionId: connection.id,
      secret: "s".repeat(32),
    });
    const action = await engine.submit("alice", {
      connectionId: connection.id,
      operation: "message.send",
      input: { recipient: "+12125550123", text: "Reviewed test" },
      idempotencyKey: "early-delivery-fixture",
    });
    assert.equal(action.state, "awaiting_approval");
    await engine.approve("alice", action.id, action.inputDigest);
    assert.equal((await engine.runOnce()).state, "succeeded");
    assert.equal(
      (await engine.action("alice", action.id)).providerState.delivery,
      "delivered",
    );
    await statusNotice("read");
    await statusNotice("delivered");
    await statusNotice("sent");
    const saved = (await engine.actions("alice")).find(
      (item) => item.id === action.id,
    );
    assert.equal(saved.providerState.delivery, "read");
    assert.equal(
      (await engine.eventContent("alice", saved.providerState.deliveryEventId))
        .status,
      "read",
    );
    assert.equal((await engine.events("alice")).length, 3);
    assert.equal((await engine.actions("bob")).length, 0);
  } finally {
    await store.close();
  }
});
