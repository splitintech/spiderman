import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { Engine } from "@splitin/spiderman-core";
import { SqliteStore } from "@splitin/spiderman-store-sqlite";
import { EncryptedVault } from "@splitin/spiderman-vault";
import { PlivoProvider } from "@splitin/spiderman-providers";

test("Plivo transcription needs separate opt-in, exact recording evidence and reviewed consent", async () => {
  const callId = "6370dd0d-e8d1-40d3-bb3b-b37ed2870201";
  const recordingId = "6370dd0d-e8d1-40d3-bb3b-b37ed2870202";
  let verifiedCall = callId;
  const calls = [];
  const provider = new PlivoProvider([], async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, method: init.method, query: new URL(url).search });
    if (path.includes("/Recording/"))
      return Response.json({
        call_uuid: verifiedCall,
        recording_id: recordingId,
      });
    if (init.method === "POST")
      return Response.json({
        api_id: "transcription-request",
        recording_id: recordingId,
      });
    return Response.json({
      recording_id: recordingId,
      transcript: "consented fixture audio",
    });
  });
  const credentials = {
    authId: "Fixture",
    authToken: "synthetic",
    recordingEnabled: true,
    transcriptionEnabled: true,
  };
  const ctx = { credentials, connection: { accountId: "Fixture" } };
  await assert.rejects(
    provider.execute(
      "call.transcribe",
      { callId, recordingId, consent: false },
      ctx,
    ),
  );
  await assert.rejects(
    provider.execute(
      "call.transcription",
      { callId, recordingId },
      { ...ctx, credentials: { ...credentials, transcriptionEnabled: false } },
    ),
    /transcription_not_enabled/,
  );
  verifiedCall = "6370dd0d-e8d1-40d3-bb3b-b37ed2870203";
  await assert.rejects(
    provider.execute(
      "call.transcribe",
      { callId, recordingId, consent: true },
      ctx,
    ),
    /recording_identity_unverified/,
  );
  assert.equal(calls.filter(({ method }) => method === "POST").length, 0);
  verifiedCall = callId;
  const submitted = await provider.execute(
    "call.transcribe",
    { callId, recordingId, consent: true },
    ctx,
  );
  const read = await provider.execute(
    "call.transcription",
    { callId, recordingId, type: "diarized" },
    ctx,
  );
  assert.equal(submitted.providerId, recordingId);
  assert.equal(submitted.data.status, "submitted");
  assert.equal(read.data.result.transcript, "consented fixture audio");
  assert.equal(calls.at(-1).query, "?type=diarized");
});
import { WebhookIngress } from "@splitin/spiderman-server";
const callId = "11111111-1111-4111-8111-111111111111";
test("phone connection verifies owned caller identity and call actions constrain audio, destinations and recording", async () => {
  let writes = 0;
  const p = new PlivoProvider(
    ["https://calls.example.test"],
    async (url, init = {}) => {
      if (init.method === "POST") {
        writes++;
        return Response.json({ api_id: "request", request_uuid: callId });
      }
      return Response.json(
        url.includes("/Number/")
          ? { number: "12125550100" }
          : { auth_id: "account" },
      );
    },
    ["https://audio.example.test"],
  );
  await p.verify({
    authId: "account",
    authToken: "synthetic",
    from: "+12125550100",
  });
  const ctx = {
    connection: { accountId: "account" },
    credentials: {
      authId: "account",
      authToken: "synthetic",
      from: "+12125550100",
    },
    signal: AbortSignal.timeout(1000),
    actionId: "a".repeat(64),
  };
  await assert.rejects(
    p.execute(
      "call.create",
      {
        recipient: "+442012345678",
        answerUrl: "https://calls.example.test/answer",
      },
      ctx,
    ),
    /call_destination_denied/,
  );
  await assert.rejects(
    p.execute(
      "call.play",
      { callId, audioUrl: "https://attacker.invalid/file.wav" },
      ctx,
    ),
    /call_audio_url_denied/,
  );
  await assert.rejects(
    p.execute("call.recordStart", { callId, consent: true }, ctx),
    /recording_not_enabled/,
  );
  assert.equal(writes, 0);
  assert.equal(
    (
      await p.execute(
        "call.play",
        { callId, audioUrl: "https://audio.example.test/synthetic.wav" },
        ctx,
      )
    ).providerId,
    "request",
  );
  assert.equal(writes, 1);
});
test("Plivo V3 callbacks use the configured public URL and persist before bounded inbound XML without exposing provider secrets", async () => {
  const store = new SqliteStore(":memory:"),
    engine = new Engine(
      store,
      new EncryptedVault(store, Buffer.alloc(32, 1)),
    ).register(
      new PlivoProvider([], async (url) =>
        Response.json(
          url.includes("/Number/")
            ? { number: "12125550100" }
            : { auth_id: "account" },
        ),
      ),
    );
  try {
    const secret = "p".repeat(32),
      c = await engine.connect("alice", "plivo", {
        authId: "account",
        authToken: secret,
        from: "+12125550100",
      }),
      ingress = new WebhookIngress(engine, {
        origin: "https://calls.example.test",
        answerOrigins: ["https://handoff.example.test"],
      }),
      route = await ingress.create("alice", {
        connectionId: c.id,
        inboundWaitSeconds: 15,
      });
    assert.equal(route.verificationSecret, undefined);
    const values = {
        CallStatus: "ringing",
        CallUUID: callId,
        Direction: "inbound",
        From: "+12125550123",
        To: "+12125550100",
      },
      nonce = "synthetic-nonce";
    const canonical =
        route.url +
        "?" +
        Object.keys(values)
          .sort()
          .map((k) => k + values[k])
          .join("") +
        "." +
        nonce,
      signature = createHmac("sha256", secret)
        .update(canonical)
        .digest("base64");
    const request = () =>
      new Request("http://internal-proxy/webhooks/" + route.id, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-plivo-signature-v3-nonce": nonce,
          "x-plivo-signature-v3": signature,
        },
        body: new URLSearchParams(values),
      });
    assert.equal(
      (await ingress.receive(route.id, request())).xml,
      '<Response><Wait length="15"/><Hangup/></Response>',
    );
    await ingress.receive(route.id, request());
    assert.equal((await engine.events("alice")).length, 1);
    const forged = request();
    forged.headers.set("x-plivo-signature-v3", "forged");
    await assert.rejects(
      ingress.receive(route.id, forged),
      /webhook_signature_invalid/,
    );
    const configured = {
      number: "+12125550100",
      greeting: "Review <A> & B",
      answerUrl: "https://handoff.example.test/approved",
    };
    for (const bad of [
      { ...configured, number: "+12125550199" },
      { ...configured, answerUrl: "https://unknown.example.test/handoff" },
      { ...configured, answerUrl: "https://a:b@handoff.example.test/handoff" },
      { ...configured, greeting: "line\ncontrol" },
    ])
      await assert.rejects(
        ingress.create("alice", { connectionId: c.id, inboundRouting: bad }),
      );
    const routed = await ingress.create("alice", {
      connectionId: c.id,
      inboundRouting: configured,
    });
    const ring = async (adjust = {}) => {
      const body = { ...values, ...adjust },
        canonical = Object.keys(body)
          .sort()
          .map((k) => k + body[k])
          .join("");
      const signature = createHmac("sha256", secret)
        .update(routed.url + "?" + canonical + "." + nonce)
        .digest("base64");
      return ingress.receive(
        routed.id,
        new Request(routed.url, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "x-plivo-signature-v3-nonce": nonce,
            "x-plivo-signature-v3": signature,
          },
          body: new URLSearchParams(body),
        }),
      );
    };
    const answer = await ring();
    assert.equal(
      answer.xml,
      '<Response><Speak>Review &lt;A&gt; &amp; B</Speak><Redirect method="POST">https://handoff.example.test/approved</Redirect></Response>',
    );
    assert.deepEqual(await ring(), answer);
    assert.equal(
      (await ring({ To: "+12125550199" })).xml,
      "<Response><Hangup/></Response>",
    );
    assert.equal((await ring({ CallStatus: "completed" })).xml, undefined);
    assert.equal((await ring({ Event: "Hangup" })).xml, undefined);
    assert.equal((await ring({ Direction: "outbound" })).xml, undefined);
    assert.equal((await engine.events("bob")).length, 0);
  } finally {
    await store.close();
  }
});
