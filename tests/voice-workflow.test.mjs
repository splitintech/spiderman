import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine, VoiceCoordinator } from "@splitin/spiderman-core";
import { SqliteStore } from "@splitin/spiderman-store-sqlite";
import { EncryptedVault } from "@splitin/spiderman-vault";
import { OzzyProvider, IMessageProvider } from "@splitin/spiderman-providers";
import { createApp } from "@splitin/spiderman-server";
function setup(voiceOrigins = ["https://voice.example.test"]) {
  let now = 1000,
    posts = [];
  const store = new SqliteStore(":memory:"),
    engine = new Engine(
      store,
      new EncryptedVault(store, Buffer.alloc(32, 9), () => now),
      () => now,
    );
  const http = async (url, init = {}) => {
    if (url.endsWith("/v1/voices") && init.method !== "POST")
      return Response.json([]);
    if (url.endsWith("/v1/voices")) {
      posts.push("enroll");
      return Response.json({ id: "voice" });
    }
    if (url.endsWith("/activate")) {
      posts.push("activate");
      return Response.json({ id: "voice", active: true });
    }
    if (url.endsWith("/v1/generations")) {
      const body = JSON.parse(init.body);
      posts.push(body.purpose);
      return Response.json(
        { id: body.purpose, voice_id: "voice", state: "queued" },
        { status: 202 },
      );
    }
    if (url.includes("/v1/generations/")) {
      const id = url.split("/").pop();
      return Response.json({
        id,
        voice_id: "voice",
        purpose: id,
        state: "completed",
        artifacts: [{ id: id + "-audio", kind: "wav" }],
      });
    }
    if (url.includes("/v1/artifacts/"))
      return new Response(Buffer.from("synthetic audio"), {
        headers: { "Content-Type": "audio/wav" },
      });
    throw Error("unexpected_url");
  };
  engine.register(new OzzyProvider(voiceOrigins, http));
  return {
    store,
    engine,
    posts,
    advance: () => {
      now += 2000;
    },
    voice: new VoiceCoordinator(engine),
  };
}
test("voice workflow survives coordinator restart and requires exact enrollment, audition, activation and generation approvals", async () => {
  const f = setup();
  try {
    const c = await f.engine.connect("alice", "ozzy", {
      endpoint: "https://voice.example.test",
      apiKey: "synthetic",
    });
    let row = await f.voice.create("alice", {
      connectionId: c.id,
      idempotencyKey: "voice-workflow-test",
      reference: {
        name: "Synthetic",
        audioBase64: "YQ==",
        mimeType: "audio/wav",
        authorized: true,
        start: 0,
        end: 10,
      },
      script: "Synthetic script",
    });
    await f.voice.tick();
    assert.deepEqual(f.posts, []);
    assert.equal(
      (await f.engine.action("alice", row.actionId)).state,
      "awaiting_approval",
    );
    const approvals = [];
    for (let i = 0; i < 30; i++) {
      for (const a of await f.engine.actions("alice"))
        if (a.state === "awaiting_approval") {
          approvals.push(a.operation);
          await f.engine.approve("alice", a.id, a.inputDigest);
        }
      await f.engine.runOnce();
      f.advance();
      await new VoiceCoordinator(f.engine).tick();
      row = await f.voice.get("alice", row.id);
      if (row.state === "ready" || row.state === "failed") break;
    }
    assert.equal(row.state, "ready", row.error);
    assert.deepEqual(approvals, [
      "voice.enroll",
      "voice.audition",
      "voice.activate",
      "voice.generate",
    ]);
    assert.deepEqual(f.posts, ["enroll", "audition", "activate", "message"]);
    assert.equal(
      (await f.engine.artifact("alice", row.artifactActionId)).bytes.toString(),
      "synthetic audio",
    );
    await assert.rejects(
      f.engine.artifact("bob", row.artifactActionId),
      /not_found/,
    );
    await assert.rejects(f.voice.get("bob", row.id), /not_found/);
    const app = createApp(f.engine, {
      voice: f.voice,
      authenticate: async (t) => (t === "alice" ? "alice" : "bob"),
    });
    assert.equal(
      (
        await app.request("/v1/artifacts/" + row.artifactActionId, {
          headers: { Authorization: "Bearer bob" },
        })
      ).status,
      404,
    );
    const res = await app.request("/v1/artifacts/" + row.artifactActionId, {
      headers: { Authorization: "Bearer alice" },
    });
    assert.equal(res.headers.get("Content-Type"), "audio/wav");
    assert.equal(await res.text(), "synthetic audio");
  } finally {
    await f.store.close();
  }
});
test("voice workflow cancellation stops pending enrollment and never activates a voice", async () => {
  const f = setup();
  try {
    const c = await f.engine.connect("alice", "ozzy", {
        endpoint: "https://voice.example.test",
        apiKey: "synthetic",
      }),
      row = await f.voice.create("alice", {
        connectionId: c.id,
        idempotencyKey: "voice-workflow-test",
        reference: {
          name: "Synthetic",
          audioBase64: "YQ==",
          mimeType: "audio/wav",
          authorized: true,
          start: 0,
          end: 10,
        },
      });
    await f.voice.cancel("alice", row.id);
    await f.voice.tick();
    await f.engine.runOnce();
    assert.equal((await f.voice.get("alice", row.id)).state, "cancelled");
    assert.deepEqual(f.posts, []);
  } finally {
    await f.store.close();
  }
});
test("new control routes reject malformed payloads and keep omitted reconnect resources", async () => {
  const f = setup();
  try {
    const c = await f.engine.connect(
      "alice",
      "ozzy",
      { endpoint: "https://voice.example.test", apiKey: "synthetic" },
      ["voice-resource"],
    );
    const app = createApp(f.engine, {
        voice: f.voice,
        authenticate: async () => "alice",
      }),
      headers = {
        Authorization: "Bearer synthetic",
        "Content-Type": "application/json",
      };
    for (const body of [
      {},
      { connectionId: c.id, reference: null },
      { connectionId: c.id, reference: {}, origin: "invalid" },
    ])
      assert.equal(
        (
          await app.request("/v1/voice", {
            method: "POST",
            headers,
            body: JSON.stringify(body),
          })
        ).status,
        400,
      );
    const response = await app.request(
      "/v1/connections/" + c.id + "/reconnect",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          credentials: {
            endpoint: "https://voice.example.test",
            apiKey: "rotated",
          },
        }),
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).resources, ["voice-resource"]);
  } finally {
    await f.store.close();
  }
});
test("voice workflow idempotency survives retries and rejects changed reference inputs", async () => {
  const f = setup();
  try {
    const c = await f.engine.connect("alice", "ozzy", {
        endpoint: "https://voice.example.test",
        apiKey: "synthetic",
      }),
      input = {
        connectionId: c.id,
        idempotencyKey: "voice-workflow-repeat",
        reference: {
          name: "Synthetic",
          audioBase64: "YQ==",
          mimeType: "audio/wav",
          authorized: true,
          start: 0,
          end: 10,
        },
      };
    const first = await f.voice.create("alice", input),
      same = await f.voice.create("alice", input);
    assert.equal(first.id, same.id);
    assert.equal((await f.engine.actions("alice")).length, 1);
    await assert.rejects(
      f.voice.create("alice", { ...input, script: "changed" }),
      /idempotency_conflict/,
    );
  } finally {
    await f.store.close();
  }
});

test("an inbound message enrolls only its owner's selected chat, including after restart and revocation", async () => {
  const f = setup(["https://voice.example.test", "https://bob-voice.example.test"]);
  try {
    const relay = "https://relay.example.test";
    f.engine.register(new IMessageProvider([relay], async () =>
      Response.json({data:{os_version:"macOS",server_version:"fixture"}})));
    const chat = "iMessage;-;selected", other = "iMessage;-;other";
    const connectVoice = owner => f.engine.connect(owner,"ozzy",{endpoint:owner === "bob" ? "https://bob-voice.example.test" : "https://voice.example.test",apiKey:"synthetic-"+owner});
    const ozzy = await connectVoice("alice"), bob = await connectVoice("bob");
    const channel = await f.engine.connect("alice","imessage",{endpoint:relay,password:"fixture"},[chat]);
    const inbound = await f.engine.ingest("alice",channel.id,"message-guid","message.received",{chatGuid:chat,isFromMe:false});
    const outsider = await f.engine.ingest("alice",channel.id,"other-guid","message.received",{chatGuid:other,isFromMe:false});
    const delivery = await f.engine.ingest("alice",channel.id,"ack-guid","message.delivery",{chatGuid:chat});
    const input = {
      connectionId:ozzy.id, idempotencyKey:"channel-enrollment",
      reference:{name:"Fixture",audioBase64:"YQ==",mimeType:"audio/wav",authorized:true,start:0,end:10},
      sourceEventId:inbound.id, script:"A synthetic fixture",
    };
    await assert.rejects(f.voice.create("bob",{...input,connectionId:bob.id}),/not_found/);
    await assert.rejects(f.voice.create("alice",{...input,sourceEventId:outsider.id}),/voice_channel_unbound/);
    await assert.rejects(f.voice.create("alice",{...input,sourceEventId:delivery.id}),/voice_source_message_required/);
    await assert.rejects(f.voice.create("alice",{...input,origin:{connectionId:channel.id,recipient:other}}),/voice_origin_conflict/);
    const app = createApp(f.engine,{voice:f.voice,authenticate:async () => "alice"});
    const response = await app.request("/v1/voice",{
      method:"POST",headers:{Authorization:"Bearer fixture","Content-Type":"application/json"},body:JSON.stringify(input)});
    assert.equal(response.status,201);
    const row = await response.json();
    assert.deepEqual(row.origin,{connectionId:channel.id,recipient:chat});
    assert.equal(row.sourceEventId,inbound.id);
    assert.equal((await new VoiceCoordinator(f.engine).create("alice",input)).id,row.id);
    await f.engine.disconnect("alice",channel.id);
    await new VoiceCoordinator(f.engine).tick();
    const disabled = await f.voice.get("alice",row.id);
    assert.equal(disabled.state,"failed"); assert.equal(disabled.error,"voice_channel_changed");
    assert.deepEqual(f.posts,[]);
  } finally {
    await f.store.close();
  }
});

test("worker resumes a matched original voice receipt without submitting enrollment again", async () => {
  const f=setup();
  try {
    const connection = await f.engine.connect("alice","ozzy",{endpoint:"https://voice.example.test",apiKey:"fixture"});
    const row = await f.voice.create("alice",{connectionId:connection.id,idempotencyKey:"matched-original",
      reference:{name:"Fixture",audioBase64:"YQ==",mimeType:"audio/wav",authorized:true,start:0,end:10}});
    const action=await f.engine.action("alice",row.actionId);
    await f.engine.approve("alice",action.id,action.inputDigest);
    await f.engine.runOnce();
    assert.equal((await f.engine.action("alice",action.id)).state,"succeeded");
    // Recreate durable interleaving: a worker paused on an uncertain receipt, then reconciliation matched it.
    await f.store.transaction(async tx=>{
      await tx.put("voice",row.id,"alice",{...row,state:"unknown_outcome",suspendedStage:"enrolling"});
    });
    await new VoiceCoordinator(f.engine).tick();
    const recovered=await f.voice.get("alice",row.id);
    assert.equal(recovered.state,"auditioning");assert.equal(recovered.suspendedStage,undefined);
    assert.notEqual(recovered.actionId,action.id);assert.deepEqual(f.posts,["enroll"]);
    await new VoiceCoordinator(f.engine).tick();
    assert.equal((await f.engine.actions("alice")).filter(a=>a.operation==="voice.enroll").length,1);
  } finally { await f.store.close(); }
});
