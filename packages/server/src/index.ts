import { WebhookIngress, installWebhooks } from "./webhooks.js";
export { WebhookIngress } from "./webhooks.js";
import type { Principal } from "./auth.js";
export { delegatedAuthenticator, type Principal } from "./auth.js";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  limitsSchema,
  reconcileInputSchema,
  connectionInputSchema,
  reconnectInputSchema,
  resourcesInputSchema,
  syncInputSchema,
  voiceInputSchema,
  approvalInputSchema,
  bookingAcceptSchema,
  bookingBindSchema,
  bookingChangeSchema,
  bookingLinkSchema,
  bookingSettlementSchema,
  subscriptionInputSchema,
  ConnectorError,
} from "@splitin/spiderman-contracts";
import type {
  SyncCoordinator,
  VoiceCoordinator,
  ReconciliationCoordinator,
  SubscriptionCoordinator,
} from "@splitin/spiderman-core";
import type { Engine } from "@splitin/spiderman-core";
export { installOAuth, type OAuthOptions } from "./oauth.js";
export type Authenticate = (
  token: string,
) => Promise<string | Principal | undefined>;
export interface ServerOptions {
  authenticate: Authenticate;
  allowedOrigins?: string[];
  sync?: SyncCoordinator;
  voice?: VoiceCoordinator;
  webhookOrigin?: string;
  answerOrigins?: readonly string[];
  reconciliation?: ReconciliationCoordinator;
  subscriptions?: SubscriptionCoordinator;
  requireWorker?: boolean;
  calendarBookings?: {
    bind(owner: string, key: string, connection: string, calendar: string): Promise<unknown>;
    get(owner: string, booking: string): Promise<unknown>;
    propose(owner: string, booking: string, revision: number, change: { event: Record<string, unknown> } | { cancel: true }): Promise<unknown>;
    settle(owner: string, booking: string): Promise<unknown>;
    inspectRemote(owner: string, booking: string): Promise<unknown>;
    acceptRemote(owner: string, booking: string, revision: number, evidence: string): Promise<unknown>;
  };
}
export function createApp(engine: Engine, options: ServerOptions) {
  const app = new Hono<{
    Variables: { owner: string; actorKind: "human" | "agent" };
  }>();
  app.use("*", bodyLimit({ maxSize: 10_000_000 }));
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const origin = c.req.header("Origin");
    if (origin && !(options.allowedOrigins ?? []).includes(origin))
      return c.json({ error: "origin_denied" }, 403);
    await next();
  });
  app.get("/live", (c) => c.json({ status: "alive" }));
  const readiness = async () => {
    try {
      return (await engine.operationalHealth(options.requireWorker)).ready;
    } catch {
      return false;
    }
  };
  app.get("/health", async (c) => {
    const ready = await readiness();
    return c.json(
      {
        status: ready ? "ready" : "unavailable",
        schemaVersion: "1",
        qualification: "automated_only",
      },
      ready ? 200 : 503,
    );
  });
  app.get("/", (c) => c.html(consoleHtml));
  app.get("/console.js", (c) =>
    c.body(consoleJs, 200, { "Content-Type": "application/javascript" }),
  );
  app.get("/console.css", (c) =>
    c.body(consoleCss, 200, { "Content-Type": "text/css" }),
  );
  app.use("/v1/*", async (c, next) => {
    const auth = c.req.header("Authorization") ?? "";
    if (!auth.startsWith("Bearer "))
      return c.json({ error: "authentication_required" }, 401);
    const owner = await options.authenticate(auth.slice(7));
    if (!owner) return c.json({ error: "authentication_required" }, 401);
    c.set("owner", typeof owner === "string" ? owner : owner.owner);
    c.set("actorKind", typeof owner === "string" ? "human" : owner.kind);
    await next();
  });
  app.use("/v1/*", async (c, next) => {
    const path = new URL(c.req.url).pathname;
    const control =
      path === "/v1/calendar-bookings" || path.startsWith("/v1/calendar-bookings/") ||
      (c.req.method !== "GET" &&
      (path === "/v1/connections" ||
        (path.startsWith("/v1/connections/") && c.req.method !== "GET") ||
        path.startsWith("/v1/oauth/") ||
        path.startsWith("/v1/policies") ||
        path.startsWith("/v1/sync") ||
        path.startsWith("/v1/webhooks") ||
        path.startsWith("/v1/subscriptions") ||
        path.endsWith("/approve") ||
        c.req.method === "DELETE"));
    if (control && c.get("actorKind") !== "human")
      return c.json({ error: "human_control_required" }, 403);
    await next();
  });
  app.get("/v1/health", async (c) => {
    const ready = await readiness();
    return c.json(
      {
        status: ready ? "ready" : "unavailable",
        schemaVersion: "1",
        qualification: "automated_only",
      },
      ready ? 200 : 503,
    );
  });
  const bookings = options.calendarBookings;
  if (bookings) {
    app.post("/v1/calendar-bookings", async (c) => {
      const input = bookingBindSchema.parse(await c.req.json());
      return c.json(bookingLinkSchema.parse(await bookings.bind(c.get("owner"), input.hostBookingKey, input.connectionId, input.calendarId)), 201);
    });
    app.get("/v1/calendar-bookings/:id", async (c) =>
      c.json(bookingLinkSchema.parse(await bookings.get(c.get("owner"), c.req.param("id")))));
    app.post("/v1/calendar-bookings/:id/propose", async (c) => {
      const input = bookingChangeSchema.parse(await c.req.json());
      const change = input.event === undefined ? { cancel: true as const } : { event: input.event };
      return c.json(await bookings.propose(c.get("owner"), c.req.param("id"), input.expectedRevision, change), 202);
    });
    app.post("/v1/calendar-bookings/:id/settle", async (c) =>
      c.json(bookingSettlementSchema.parse(await bookings.settle(c.get("owner"), c.req.param("id")))));
    app.post("/v1/calendar-bookings/:id/inspect", async (c) =>
      c.json(await bookings.inspectRemote(c.get("owner"), c.req.param("id")), 202));
    app.post("/v1/calendar-bookings/:id/accept", async (c) => {
      const input = bookingAcceptSchema.parse(await c.req.json());
      return c.json(bookingLinkSchema.parse(await bookings.acceptRemote(c.get("owner"), c.req.param("id"), input.expectedRevision, input.evidenceActionId)));
    });
  }
  if (options.subscriptions) {
    app.get("/v1/subscriptions", async (c) =>
      c.json(await options.subscriptions!.list(c.get("owner"))),
    );
    app.post("/v1/subscriptions", async (c) =>
      c.json(
        await options.subscriptions!.create(
          c.get("owner"),
          subscriptionInputSchema.parse(await c.req.json()),
        ),
        201,
      ),
    );
    app.post("/v1/subscriptions/:id/pause", async (c) =>
      c.json(
        await options.subscriptions!.pause(c.get("owner"), c.req.param("id")),
      ),
    );
    app.post("/v1/subscriptions/:id/resume", async (c) =>
      c.json(
        await options.subscriptions!.resume(c.get("owner"), c.req.param("id")),
      ),
    );
  }
  if (options.reconciliation) {
    app.get("/v1/reconciliations", async (c) =>
      c.json(await options.reconciliation!.list(c.get("owner"))),
    );
    app.post("/v1/actions/:id/reconcile", async (c) => {
      const body = reconcileInputSchema.parse(await c.req.json());
      return c.json(
        await options.reconciliation!.create(
          c.get("owner"),
          c.req.param("id"),
          body.resource,
        ),
        202,
      );
    });
  }
  app.get("/v1/actions/dead-letter", async (c) =>
    c.json(
      (await engine.actions(c.get("owner"))).filter((a) =>
        ["failed", "unknown_outcome"].includes(a.state),
      ),
    ),
  );
  if (options.voice) {
    app.get("/v1/voice", async (c) =>
      c.json(await options.voice!.list(c.get("owner"))),
    );
    app.get("/v1/voice/:id", async (c) =>
      c.json(await options.voice!.get(c.get("owner"), c.req.param("id"))),
    );
    app.post("/v1/voice", async (c) => {
      const body = voiceInputSchema.parse(await c.req.json());
      return c.json(await options.voice!.create(c.get("owner"), body), 201);
    });
    app.post("/v1/voice/:id/cancel", async (c) =>
      c.json(await options.voice!.cancel(c.get("owner"), c.req.param("id"))),
    );
  }
  if (options.sync) {
    app.get("/v1/sync", async (c) =>
      c.json(await options.sync!.list(c.get("owner"))),
    );
    app.post("/v1/sync", async (c) => {
      const body = syncInputSchema.parse(await c.req.json());
      return c.json(await options.sync!.create(c.get("owner"), body), 201);
    });
    app.post("/v1/sync/:id/pause", async (c) =>
      c.json(await options.sync!.pause(c.get("owner"), c.req.param("id"))),
    );
    app.post("/v1/sync/:id/resume", async (c) =>
      c.json(await options.sync!.resume(c.get("owner"), c.req.param("id"))),
    );
  }
  app.get("/v1/connections", async (c) =>
    c.json(await engine.connections(c.get("owner"))),
  );
  app.post("/v1/connections", async (c) => {
    const body = connectionInputSchema.parse(await c.req.json());
    return c.json(
      await engine.connect(
        c.get("owner"),
        body.provider,
        body.credentials,
        body.resources,
      ),
      201,
    );
  });
  app.post("/v1/connections/:id/imessage/spool/:actionId", async (c) => {
    const owner = c.get("owner"), id = c.req.param("id");
    const action = await engine.action(owner, c.req.param("actionId"));
    const connection = await engine.connection(owner, id);
    if (connection.provider !== "imessage" || connection.status !== "ready" ||
        action.connectionId !== id || action.operation !== "message.spool" ||
        action.connectionRevision !== connection.revision || action.state !== "succeeded")
      throw new ConnectorError("spool_receipt_mismatch");
    const result = await engine.result(owner, action.id) as {
      chatGuid: string; messages: {guid: string; isFromMe: boolean}[]; missingIds: string[];
    };
    if (!connection.resources.includes(result.chatGuid)) throw new ConnectorError("explicit_chat_required");
    const eventIds = [];
    for (const message of result.messages) {
      if (message.isFromMe !== false) throw new ConnectorError("spool_receipt_mismatch");
      const event = await engine.ingest(owner, id, message.guid, "message.received", { ...message, chatGuid: result.chatGuid }, async (tx) => {
        const current = await tx.get<import("@splitin/spiderman-contracts").Connection>("connection", id);
        if (current?.owner !== owner || current.status !== "ready" || current.revision !== action.connectionRevision || !current.resources.includes(result.chatGuid))
          throw new ConnectorError("connection_changed");
      });
      eventIds.push(event.id);
    }
    return c.json({ eventIds, missingIds: result.missingIds });
  });
  app.post("/v1/connections/:id/reconnect", async (c) => {
    const body = reconnectInputSchema.parse(await c.req.json());
    return c.json(
      await engine.reconnect(
        c.get("owner"),
        c.req.param("id"),
        body.credentials,
        body.resources,
        body.expectedRevision,
      ),
    );
  });
  app.patch("/v1/connections/:id/limits", async (c) =>
    c.json(
      await engine.limits(
        c.get("owner"),
        c.req.param("id"),
        limitsSchema.parse(await c.req.json()),
      ),
    ),
  );
  app.patch("/v1/connections/:id/resources", async (c) => {
    const body = resourcesInputSchema.parse(await c.req.json());
    return c.json(
      await engine.resources(c.get("owner"), c.req.param("id"), body.resources),
    );
  });
  app.get("/v1/doctor", async (c) =>
    c.json(
      await engine.doctor(c.get("owner"), c.req.query("probe") === "true"),
    ),
  );
  app.delete("/v1/connections/:id", async (c) => {
    await engine.disconnect(c.get("owner"), c.req.param("id"));
    return c.json({ disconnected: true });
  });
  app.get("/v1/connections/:id/capabilities", async (c) =>
    c.json(await engine.capabilities(c.get("owner"), c.req.param("id"))),
  );
  app.get("/v1/artifacts/:id", async (c) => {
    const artifact = await engine.artifact(c.get("owner"), c.req.param("id"));
    c.header("Content-Type", artifact.contentType);
    c.header(
      "Content-Disposition",
      'attachment; filename="' + artifact.filename + '"',
    );
    return c.body(new Uint8Array(artifact.bytes));
  });
  app.get("/v1/actions", async (c) =>
    c.json(await engine.actions(c.get("owner"))),
  );
  app.post("/v1/actions", async (c) =>
    c.json(await engine.submit(c.get("owner"), await c.req.json()), 202),
  );
  app.get("/v1/actions/:id", async (c) =>
    c.json(await engine.action(c.get("owner"), c.req.param("id"))),
  );
  app.get("/v1/actions/:id/result", async (c) =>
    c.json(await engine.result(c.get("owner"), c.req.param("id"))),
  );
  app.get("/v1/actions/:id/preview", async (c) =>
    c.json(await engine.preview(c.get("owner"), c.req.param("id"))),
  );
  app.post("/v1/actions/:id/approve", async (c) => {
    const body = approvalInputSchema.parse(await c.req.json());
    return c.json(
      await engine.approve(c.get("owner"), c.req.param("id"), body.digest),
    );
  });
  app.post("/v1/actions/:id/cancel", async (c) =>
    c.json(await engine.cancel(c.get("owner"), c.req.param("id"))),
  );
  app.post("/v1/policies", async (c) =>
    c.json(await engine.policy(c.get("owner"), await c.req.json()), 201),
  );
  app.delete("/v1/policies/:id", async (c) => {
    await engine.removePolicy(c.get("owner"), c.req.param("id"));
    return c.json({ deleted: true });
  });
  app.get("/v1/policies", async (c) =>
    c.json(await engine.policies(c.get("owner"))),
  );
  app.get("/v1/export", async (c) =>
    c.json(await engine.export(c.get("owner"))),
  );
  app.delete("/v1/data", async (c) =>
    c.json(await engine.deleteData(c.get("owner"))),
  );
  app.post("/v1/actions/:id/retry", async (c) =>
    c.json(await engine.retry(c.get("owner"), c.req.param("id"))),
  );
  app.get("/v1/events/:id/content", async (c) =>
    c.json(await engine.eventContent(c.get("owner"), c.req.param("id"))),
  );
  app.get("/v1/events", async (c) =>
    c.json(await engine.events(c.get("owner"))),
  );
  if (options.webhookOrigin)
    installWebhooks(
      app,
      new WebhookIngress(engine, {
        origin: options.webhookOrigin,
        answerOrigins: options.answerOrigins,
        sync: options.sync,
      }),
    );
  app.onError((error, c) => {
    if (error instanceof ConnectorError)
      return c.json(
        { error: error.code },
        error.code === "not_found" ? 404 : 409,
      );
    if (error.name === "ZodError" || error instanceof SyntaxError)
      return c.json({ error: "validation_failed" }, 400);
    return c.json({ error: "internal_error" }, 500);
  });
  return app;
}
const consoleHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Spiderman connections</title><link rel="stylesheet" href="/console.css"></head><body><main><p class="eyebrow">SPIDERMAN / DEVELOPER CONSOLE</p><h1>Your accounts.<br>Your agent. Your control.</h1><p>Inspect personal connections and approve exact actions. Credentials stay out of URLs and browser storage.</p><form id="auth"><label>Personal API token<input id="token" type="password" autocomplete="off" required></label><button>Connect console</button></form><p id="status" role="status"></p><section aria-labelledby="connections-title"><h2 id="connections-title">Connections</h2><ul id="connections"></ul></section><section aria-labelledby="actions-title"><h2 id="actions-title">Actions</h2><ul id="actions"></ul><button id="refresh" hidden>Refresh</button></section></main><script src="/console.js" defer></script></body></html>`;
const consoleCss = `:root{font-family:system-ui,sans-serif;background:#f6f3ed;color:#202326}body{margin:0}main{max-width:880px;margin:auto;padding:clamp(20px,5vw,64px)}.eyebrow{font-size:12px;letter-spacing:.12em;color:#58615e}h1{font-size:clamp(32px,6vw,60px);line-height:1.08;font-weight:550;letter-spacing:-.045em}p{max-width:620px;line-height:1.6}form{display:flex;gap:12px;align-items:end;flex-wrap:wrap}label{display:grid;gap:8px;flex:1}input,button{font:inherit;border-radius:8px;padding:12px;border:1px solid #b8c2b8;min-height:44px;box-sizing:border-box}button{background:#174c3b;color:white;cursor:pointer}input{width:100%;min-width:160px}pre{white-space:pre-wrap;overflow-wrap:anywhere}section{margin-top:40px;border-top:1px solid #cbd0c8}ul{padding:0;list-style:none}li{padding:16px 0;border-bottom:1px solid #d8dbd4;overflow-wrap:anywhere}li button{margin-top:10px;display:block}button:focus-visible,input:focus-visible{outline:3px solid #c47825;outline-offset:3px}`;
const consoleJs = `let token='';const byId=id=>document.getElementById(id);async function api(path,method='GET',body){const response=await fetch('/v1/'+path,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});const data=await response.json();if(!response.ok)throw Error(data.error);return data;}async function refresh(){try{const connections=await api('connections'),actions=await api('actions');byId('connections').replaceChildren(...connections.map(c=>{const li=document.createElement('li');li.textContent=c.provider+' · '+c.accountId+' · '+c.status;return li;}));byId('actions').replaceChildren(...await Promise.all(actions.map(async a=>{const li=document.createElement('li');li.dataset.actionId=a.id;li.textContent=a.operation+' · '+a.state+' · '+a.inputDigest;if(a.state==='awaiting_approval'){const preview=await api('actions/'+a.id+'/preview');const pre=document.createElement('pre');pre.textContent=JSON.stringify(preview.input,null,2);li.append(pre);const button=document.createElement('button');button.textContent='Approve exact action';button.onclick=async()=>{try{await api('actions/'+a.id+'/approve','POST',{digest:a.inputDigest});await refresh();}catch(e){byId('status').textContent=e.message;}};li.append(button);}return li;})));byId('status').textContent='Connected. Personal records only.';byId('refresh').hidden=false;}catch(e){byId('status').textContent=e.message;}}byId('auth').onsubmit=event=>{event.preventDefault();token=byId('token').value;byId('token').value='';refresh();};byId('refresh').onclick=refresh;`;
