import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GoogleProvider,
  OutlookProvider,
  OzzyProvider,
  WhatsAppBusinessProvider,
  PlivoProvider,
  RcsBusinessProvider,
  MatrixMessagesProvider,
  refreshing,
} from "@splitin/spiderman-providers";
import { Engine } from "@splitin/spiderman-core";
import { SqliteStore } from "@splitin/spiderman-store-sqlite";
import { EncryptedVault } from "@splitin/spiderman-vault";
const context = (credentials = {}) => ({
  connection: { accountId: "alice@example.test" },
  credentials,
  actionId: "abc123abc123abc123abc123abc123ab",
  idempotencyKey: "fixture-key-0001",
  signal: AbortSignal.timeout(1000),
});
test("Gmail verifies identity/scopes from provider token info, not caller claims", async () => {
  const p = new GoogleProvider("gmail", async () =>
    Response.json({
      email: "actual@example.test",
      scope: "https://www.googleapis.com/auth/gmail.readonly",
    }),
  );
  assert.deepEqual(
    await p.verify({ accessToken: "fixture", scopes: ["mail.send"] }),
    { accountId: "actual@example.test", scopes: ["mail.read"] },
  );
});
test("Gmail recipient mismatch prevents an external submission", async () => {
  let calls = 0;
  const p = new GoogleProvider("gmail", async () => {
    calls++;
    return Response.json({ id: "sent" });
  });
  await assert.rejects(
    p.execute(
      "mail.send",
      {
        raw: Buffer.from("To: hidden@example.test\r\n\r\ntext").toString(
          "base64url",
        ),
        recipients: ["approved@example.test"],
      },
      context({ accessToken: "fixture" }),
    ),
    /mime_recipient_mismatch/,
  );
  assert.equal(calls, 0);
});
test("Calendar sends an actual conditional provider update, not an OAuth sync request", async () => {
  let request;
  const p = new GoogleProvider("google-calendar", async (url, init) => {
    request = { url, init };
    return Response.json({ id: "event-id", etag: "new" });
  });
  const event = {
    summary: "Tour",
    start: {
      dateTime: "2026-11-13T10:00:00-05:00",
      timeZone: "America/New_York",
    },
    end: { dateTime: "2026-11-13T11:00:00-05:00" },
  };
  const result = await p.execute(
    "calendar.update",
    {
      calendarId: "calendar@example.test",
      eventId: "event-id",
      etag: "original",
      event,
    },
    context({ accessToken: "fixture" }),
  );
  assert.equal(result.providerId, "event-id");
  assert.equal(request.init.headers["If-Match"], "original");
  assert.equal(request.init.method, "PUT");
  assert.equal(JSON.parse(request.init.body).summary, "Tour");
  assert.match(request.url, /calendar\/v3\/calendars\//);
});
test("selected-resource policy blocks other Drive files and broad search", async () => {
  const store = new SqliteStore(":memory:"),
    vault = new EncryptedVault(store, Buffer.alloc(32, 2)),
    engine = new Engine(store, vault);
  let fetched = 0;
  engine.register(
    new GoogleProvider("google-drive", async (url) => {
      fetched++;
      return Response.json(
        url.includes("tokeninfo")
          ? {
              email: "alice@example.test",
              scope: "https://www.googleapis.com/auth/drive.file",
            }
          : { id: "selected" },
      );
    }),
  );
  try {
    const c = await engine.connect(
      "alice",
      "google-drive",
      { accessToken: "fixture" },
      ["selected"],
    );
    await assert.rejects(
      engine.submit("alice", {
        connectionId: c.id,
        operation: "drive.get",
        input: { fileId: "other" },
        idempotencyKey: "request-key-1",
      }),
      /resource_denied/,
    );
    await assert.rejects(
      engine.submit("alice", {
        connectionId: c.id,
        operation: "drive.search",
        input: {},
        idempotencyKey: "request-key-2",
      }),
      /broad_resource_grant_required/,
    );
    assert.equal(fetched, 2);
    const action = await engine.submit("alice", {
      connectionId: c.id,
      operation: "drive.get",
      input: { fileId: "selected" },
      idempotencyKey: "request-key-3",
    });
    await engine.runOnce();
    assert.equal((await engine.action("alice", action.id)).state, "succeeded");
  } finally {
    await store.close();
  }
});
test("Drive and Sheets apply exact owner-selected resources only after the provider confirms access", async () => {
  const store = new SqliteStore(":memory:");
  const engine = new Engine(store, new EncryptedVault(store, Buffer.alloc(32, 4)));
  let deleted = false;
  const requests = [];
  try {
    for (const provider of ["google-drive", "google-sheets"]) {
      const p = new GoogleProvider(provider, async (input, opts) => {
        const url = new URL(input);
        const id = url.pathname.split("/").at(-1);
        requests.push(url.pathname);
        if (id === "tokeninfo") return Response.json({ email: "alice@example.test", scope: "https://www.googleapis.com/auth/drive.file" });
        assert.equal(opts.method, "GET");
        if (id === "unavailable") return new Response(null, { status: 403 });
        return Response.json({ id, spreadsheetId: id, trashed: deleted });
      });
      engine.register(p);
      const c = await engine.connect("alice", provider, { accessToken: "fixture" }, []);
      await assert.rejects(engine.resources("bob", c.id, ["selected"]), /not_found/);
      await assert.rejects(engine.resources("alice", c.id, ["unavailable"]), /provider_permission_denied/);
      assert.deepEqual((await engine.connection("alice", c.id)).resources, []);
      deleted = true;
      await assert.rejects(engine.resources("alice", c.id, ["selected"]), /resource_selection_unverified/);
      deleted = false;
      assert.deepEqual((await engine.resources("alice", c.id, ["selected"])).resources, ["selected"]);
      const count = requests.length;
      assert.deepEqual((await engine.resources("alice", c.id, [])).resources, []);
      assert.equal(requests.length, count);
    }
  } finally { await store.close(); }
});
test("Graph pagination refuses credential exfiltration through an arbitrary nextLink", async () => {
  let calls = 0;
  const p = new OutlookProvider(async () => {
    calls++;
    return Response.json({});
  });
  await assert.rejects(
    p.execute(
      "mail.search",
      { nextLink: "https://attacker.invalid/collect" },
      context({ accessToken: "fixture" }),
    ),
    /graph_cursor_invalid/,
  );
  assert.equal(calls, 0);
});
test("Graph accepted response without draft identity is uncertain", async () => {
  const p = new OutlookProvider(
    async () => new Response(null, { status: 202 }),
  );
  await assert.rejects(
    p.execute(
      "mail.send",
      { recipients: ["bob@example.test"], subject: "Fixture", body: "Fixture" },
      context({ accessToken: "fixture" }),
    ),
    (error) => error.code === "graph_draft_receipt_missing" && error.uncertain,
  );
});
test("transport loss during a mutation is uncertain, not successful or safely retryable", async () => {
  const p = new GoogleProvider("google-calendar", async () => {
    throw Error("socket lost after write");
  });
  await assert.rejects(
    p.execute(
      "calendar.create",
      {
        calendarId: "primary",
        event: {
          summary: "Fixture",
          start: { dateTime: "2026-11-13T10:00:00Z" },
          end: { dateTime: "2026-11-13T11:00:00Z" },
        },
      },
      context({ accessToken: "fixture" }),
    ),
    (error) => error.uncertain === true,
  );
});
test("Ozzy cannot activate an audition belonging to another voice", async () => {
  let calls = 0;
  const p = new OzzyProvider(["http://127.0.0.1:8000"], async () => {
    calls++;
    return Response.json({ state: "completed", voice_id: "different" });
  });
  await assert.rejects(
    p.execute(
      "voice.activate",
      { voiceId: "owned", auditionJobId: "audition", approved: true },
      context({ endpoint: "http://127.0.0.1:8000", apiKey: "fixture" }),
    ),
    /audition_not_ready_or_wrong_voice/,
  );
  assert.equal(calls, 1);
});
test("Ozzy supplied endpoint is operator allowlisted before attaching credentials", async () => {
  const p = new OzzyProvider([]);
  await assert.rejects(
    p.verify({ endpoint: "https://attacker.invalid", apiKey: "fixture" }),
    /endpoint_not_allowlisted/,
  );
});
test("WhatsApp missing receipt is uncertain and business sender is bound", async () => {
  let body;
  const p = new WhatsAppBusinessProvider("v27.0", async (_url, init) => {
    body = JSON.parse(init.body);
    return Response.json({});
  });
  await assert.rejects(
    p.execute(
      "message.send",
      { recipient: "+12125550123", text: "Fixture" },
      context({ phoneNumberId: "123", accessToken: "fixture" }),
    ),
    (error) => error.code === "send_receipt_missing" && error.uncertain,
  );
  assert.equal(body.messaging_product, "whatsapp");
});
test("Plivo rejects an unapproved answer URL before calling a provider", async () => {
  let calls = 0;
  const p = new PlivoProvider([], async () => {
    calls++;
    return Response.json({});
  });
  await assert.rejects(
    p.execute(
      "call.create",
      { recipient: "+12125550123", answerUrl: "https://attacker.invalid/xml" },
      context({ authId: "id", authToken: "fixture", from: "+12125550124" }),
    ),
    /call_answer_url_denied/,
  );
  assert.equal(calls, 0);
});
test("Matrix bridge never silently changes a requested transport", async () => {
  let calls = 0;
  const p = new MatrixMessagesProvider(
    ["https://matrix.example.test"],
    async () => {
      calls++;
      return Response.json({});
    },
  );
  await assert.rejects(
    p.execute(
      "message.send",
      { recipient: "!room:example.test", text: "Fixture", transport: "rcs" },
      context({
        endpoint: "https://matrix.example.test",
        accessToken: "fixture",
        rooms: {
          "!room:example.test": {
            owner: "alice@example.test",
            transport: "sms",
          },
        },
      }),
    ),
    /bridge_transport_unverified/,
  );
  assert.equal(calls, 0);
});
test("RCS business receipt is explicitly RCS; no SMS adapter fallback is used", async () => {
  let url;
  const p = new RcsBusinessProvider(async (value) => {
    url = value;
    return Response.json({ name: "phones/123/agentMessages/fixture" });
  });
  const result = await p.execute(
    "message.send",
    { recipient: "+12125550123", text: "Fixture" },
    context({ agentId: "agent", accessToken: "fixture" }),
  );
  assert.equal(result.data.transport, "rcs-business");
  assert.match(url, /rcsbusinessmessaging.googleapis.com/);
});
test("rotating OAuth refresh token is saved before executing provider work", async () => {
  const order = [],
    provider = {
      manifest: { operations: [{ name: "read", scopes: [] }] },
      verify: async () => ({ accountId: "alice@example.test", scopes: [] }),
      execute: async (_op, _input, ctx) => {
        order.push("execute");
        assert.equal(ctx.credentials.accessToken, "new");
        return { data: {} };
      },
    };
  const p = refreshing(provider, async () =>
    Response.json({
      access_token: "new",
      refresh_token: "rotated",
      expires_in: 3600,
    }),
  );
  await p.execute(
    "read",
    {},
    {
      ...context({
        accessToken: "old",
        refreshToken: "refresh",
        clientId: "id",
        clientSecret: "fixture",
        expiresAt: 0,
        tokenEndpoint: "https://oauth2.googleapis.com/token",
      }),
      updateCredentials: async (next) => {
        order.push("save");
        assert.equal(next.refreshToken, "rotated");
      },
    },
  );
  assert.deepEqual(order, ["save", "execute"]);
});

test("WhatsApp Business media and replies carry the reviewed recipient and uploaded media ID", async () => {
  const sent = [];
  const provider = new WhatsAppBusinessProvider("v27.0", async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return Response.json({ messages: [{ id: "accepted-fixture" }] });
  });
  const ctx = context({ accessToken: "fixture", phoneNumberId: "12345" });
  const recipient = "+12125550123";
  const receipt = await provider.execute("message.media", { recipient, mediaType: "document", mediaId: "456",
    filename: "schedule.pdf", caption: "Schedule", replyTo: "original" }, ctx);
  assert.equal(receipt.data.delivery, "submitted");
  assert.deepEqual(sent[0], { messaging_product: "whatsapp", to: recipient, type: "document",
    document: { id: "456", filename: "schedule.pdf", caption: "Schedule" }, context: { message_id: "original" } });
  await assert.rejects(provider.execute("message.media", {recipient, mediaType:"audio", mediaId:"456", caption:"invalid"}, ctx));
  await assert.rejects(provider.execute("message.media", {recipient, mediaType:"image", mediaId:"https://example.invalid"}, ctx));
  assert.equal(sent.length, 1);
});

test("Gmail permits a reviewed sender alias only after current account verification", async () => {
  let posted = 0;
  const p = new GoogleProvider("gmail", async (url, init) => {
    if (String(url).includes("/settings/sendAs")) return Response.json({sendAs:[
      {sendAsEmail:"team@example.test",verificationStatus:"accepted"},
      {sendAsEmail:"pending@example.test",verificationStatus:"pending"}]});
    posted++;
    const raw = Buffer.from(JSON.parse(init.body).raw, "base64url").toString();
    assert.match(raw, /^From: team@example.test\r?$/m);
    return Response.json({id:"fixture-id"});
  });
  const ctx = context({accessToken:"fixture"});
  const message = {recipients:["bob@example.test"],subject:"Visit",text:"Confirmed"};
  assert.deepEqual((await p.execute("mail.senderAliases", {}, ctx)).data.aliases, ["team@example.test"]);
  await assert.rejects(p.execute("mail.send",{...message,senderAlias:"pending@example.test"},ctx),/sender_alias_unverified/);
  assert.equal(posted,0);
  await p.execute("mail.send",{...message,senderAlias:"team@example.test"},ctx);
  assert.equal(posted,1);
});

test("Calendar patches only reviewed fields and verifies retained action, changed ETag and exact effect", async () => {
  const { googleReconciliationStrategies } = await import("@splitin/spiderman-provider-google");
  const capture = [];
  const ctx = context({accessToken:"fixture"});
  const input = { calendarId:"cal", eventId:"chosen", etag:'"v1"', patch:{
    summary:"Reviewed time", start:{dateTime:"2026-11-20T09:00:00-05:00"}, end:{dateTime:"2026-11-20T10:00:00-05:00"},
  }};
  const echoed = {id:"chosen",etag:'"v2"',summary:"Reviewed time",start:{dateTime:"2026-11-20T14:00:00Z"},
    end:{dateTime:"2026-11-20T15:00:00Z"},extendedProperties:{private:{spidermanAction:ctx.actionId}},
    attendees:[{email:"fixture@example.test"}]};
  const provider = new GoogleProvider("google-calendar", async (url, init) => {
    capture.push({url, init}); return Response.json(init.method === "GET" ? {id:"chosen", etag:input.etag} : echoed);
  });
  assert.equal((await provider.execute("calendar.patch",input,ctx)).providerId,"chosen");
  const {init} = capture.at(-1);
  assert.equal(init.method,"PATCH"); assert.equal(init.headers["If-Match"],'"v1"');
  assert.deepEqual(Object.keys(JSON.parse(init.body)).sort(),["end","extendedProperties","start","summary"]);
  const operation = provider.manifest.operations.find(op=>op.name==="calendar.patch");
  for(const patch of [{attendees:[]},{start:input.patch.start},{}]) assert.equal(operation.input.safeParse({...input,patch}).success,false);
  assert.equal(operation.input.safeParse({...input,etag:"*"}).success,false);
  const strategy = googleReconciliationStrategies().find(s=>s.operations.includes("calendar.patch"));
  const action = {id:ctx.actionId,operation:"calendar.patch"};
  assert.deepEqual(strategy.request(action,input),{operation:"calendar.get",input:{calendarId:"cal",eventId:"chosen"}});
  assert.equal(strategy.resolve(echoed,action,input).providerId,"chosen");
  for(const change of [{id:"other"},{summary:"Changed again"},{etag:'"v1"'},{extendedProperties:{}},{status:"cancelled"}])
    assert.equal(strategy.resolve({...echoed,...change},action,input),undefined);
  const incomplete = new GoogleProvider("google-calendar",async(_url,init)=>Response.json(init.method === "GET" ? {id:"chosen",etag:input.etag} : {id:"chosen"}));
  await assert.rejects(incomplete.execute("calendar.patch",input,ctx),e=>e.code==="calendar_patch_receipt_unverified" && e.uncertain);
});

test("a reviewed Google tour moves only the pinned occurrence, including across DST", async () => {
  const ctx = context({accessToken:"fixture"});
  const binding = {eventId:"instance", recurringEventId:"series", originalStartTime:"2027-11-07T05:30:00Z"};
  const chosen = {id:"instance", recurringEventId:"series", originalStartTime:{dateTime:"2027-11-07T01:30:00-04:00",timeZone:"America/New_York"},etag:'"before"'};
  const input = {calendarId:"cal",eventId:"instance",etag:chosen.etag,eventBinding:binding,patch:{
    start:{dateTime:"2027-11-08T15:00:00Z"},end:{dateTime:"2027-11-08T16:00:00Z"}}};
  const events = new Map([["instance",chosen],["series",{id:"series",recurrence:["RRULE:FREQ=WEEKLY"]}],["neighbor",{...chosen,id:"neighbor"}]]);
  const mutations=[];
  const provider=new GoogleProvider("google-calendar",async(url,init)=>{
    const id=new URL(url).pathname.split("/").pop(), before=events.get(id);
    if (init.method==="GET") return Response.json(before);
    mutations.push(id);
    const after={...before,...JSON.parse(init.body),etag:'"after"'};
    events.set(id,after);
    return Response.json(after);
  });
  await provider.execute("calendar.patch",input,ctx);
  assert.deepEqual(mutations,["instance"]);
  assert.deepEqual(events.get("series"),{id:"series",recurrence:["RRULE:FREQ=WEEKLY"]});
  assert.deepEqual(events.get("neighbor"),{...chosen,id:"neighbor"});
  for (const other of [{...chosen,recurringEventId:"replacement"}, {...chosen,originalStartTime:{dateTime:"2027-11-07T01:30:00-05:00"}},
    {...chosen,originalStartTime:{dateTime:"2027-11-07T01:30:00",timeZone:"America/New_York"}}, {...chosen,recurrence:["RRULE:FREQ=WEEKLY"]}]) {
    events.set("instance",other);
    await assert.rejects(provider.execute("calendar.patch",input,ctx), e=>e.code==="calendar_event_binding_changed");
  }
  events.set("instance",chosen);
  const {eventBinding:unused,...unbound}=input;
  await assert.rejects(provider.execute("calendar.patch",unbound,ctx),e=>e.code==="calendar_event_binding_changed");
  assert.equal(mutations.length,1);
});
