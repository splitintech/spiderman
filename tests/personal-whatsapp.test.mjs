import assert from "node:assert/strict";
import { test } from "node:test";
import { Engine } from "@splitin/spiderman-core";
import { SqliteStore } from "@splitin/spiderman-store-sqlite";
import { EncryptedVault } from "@splitin/spiderman-vault";
import {
  baileysDevice,
  PairedWhatsAppProvider,
  PersonalWhatsAppSessions,
} from "@splitin/spiderman-provider-whatsapp";

test("opt-in WhatsApp device binds a human pairing to one encrypted owner and resumes after restart", async () => {
  const store = new SqliteStore(":memory:");
  const engine = new Engine(
    store,
    new EncryptedVault(store, Buffer.alloc(32, 9)),
  );
  const account = "+15551234567",
    peer = "+15551234568",
    sibling = "+15551234569";
  const payload = Buffer.from("private-key-fixture");
  const submissions = [];
  let logouts = 0;
  let visits = 0;
  const factory = {
    codec: baileysDevice().codec,
    async open({ auth, save, onCode, onInbound }) {
      visits++;
      if (onCode) {
        assert.equal(auth.creds.registered, false);
        onCode("PAIRCODE");
        await auth.keys.set({
          "sender-key-memory": { fixture: { value: payload } },
        });
        await save({ registered: true });
      } else {
        assert.equal(auth.creds.registered, true);
        assert.deepEqual(
          (await auth.keys.get("sender-key-memory", ["fixture"])).fixture.value,
          payload,
        );
      }
      return {
        accountId: account,
        async catchUp() {
          await onInbound({
            id: "fixture-inbound",
            from: peer,
            type: "text",
            text: "selected",
          });
          await onInbound({
            id: "fixture-other",
            from: sibling,
            type: "text",
            text: "unselected",
          });
        },
        async send(recipient, content) {
          submissions.push({ recipient, content });
          return "fixture-whatsapp-id";
        },
        async logout() {
          logouts++;
        },
        async close() {},
      };
    },
  };
  try {
    let sessions = new PersonalWhatsAppSessions(engine, factory);
    let code;
    const paired = await sessions.pair("alice", account, (value) => {
      code = value;
    });
    assert.equal(code, "PAIRCODE");
    assert.deepEqual(await sessions.list("bob"), []);
    assert.doesNotMatch(
      JSON.stringify(
        await store.transaction((tx) => tx.list("secret", "alice")),
      ),
      /private-key-fixture|PAIRCODE/,
    );
    sessions = new PersonalWhatsAppSessions(engine, factory);
    engine.register(new PairedWhatsAppProvider(sessions));
    await assert.rejects(
      engine.connect("bob", "whatsapp-personal", { sessionId: paired.id }, [
        peer,
      ]),
      /not_found/,
    );
    const connection = await engine.connect(
      "alice",
      "whatsapp-personal",
      { sessionId: paired.id },
      [peer],
    );
    const send = {
      connectionId: connection.id,
      operation: "message.media",
      input: {
        recipient: peer,
        contentType: "image/png",
        contentBase64: "YQ==",
      },
      idempotencyKey: "reviewed-personal-image",
    };
    await assert.rejects(
      engine.submit("alice", {
        ...send,
        input: { ...send.input, recipient: sibling },
      }),
      /resource_denied/,
    );
    const proposed = await engine.submit("alice", send);
    assert.equal(proposed.state, "awaiting_approval");
    assert.equal(await engine.runOnce(), undefined);
    await engine.approve("alice", proposed.id, proposed.inputDigest);
    assert.equal((await engine.runOnce()).providerId, "fixture-whatsapp-id");
    for (let i = 0; i < 2; i++) {
      await engine.submit("alice", {
        connectionId: connection.id,
        operation: "message.catchUp",
        input: { peer },
        idempotencyKey: `fixture-catchup-${i}`,
      });
      assert.equal((await engine.runOnce()).state, "succeeded");
    }
    const events = await engine.events("alice");
    assert.equal(events.length, 1);
    assert.equal((await engine.eventContent("alice", events[0].id)).from, peer);
    assert.deepEqual(await engine.events("bob"), []);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].content.image.toString(), "a");
    await engine.disconnect("alice", connection.id);
    await sessions.unpair("alice", paired.id);
    assert.equal(logouts, 1);
    assert.equal(visits, 5);
    await assert.rejects(sessions.identity("alice", paired.id), /not_found/);
    await assert.rejects(engine.submit("alice", send), /connection_not_ready/);
  } finally {
    await store.close();
  }
});
