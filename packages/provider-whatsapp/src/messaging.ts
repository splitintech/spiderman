import { z } from "zod";
import { businessMedia, businessMediaOperations } from "./business-media.js";
import { ConnectorError, type Operation } from "@splitin/spiderman-contracts";
import type { Provider, ProviderContext } from "@splitin/spiderman-core";
import {
  binary,
  json,
  required,
  localEndpoint,
  stagedMediaBytes,
  type Http,
} from "@splitin/spiderman-provider-kit";
const address = z.string().min(1).max(300),
  text = z.string().min(1).max(10000),
  phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const sendSchema = z.object({ recipient: address, text }).strict();
const send: Operation = {
  name: "message.send",
  risk: "write",
  scopes: ["messages"],
  input: sendSchema,
  recipientKeys: ["recipient"],
};
const replyTo = z.string().min(1).max(512).optional();
const businessText = z.object({ recipient: phone, text, replyTo }).strict();
const media = z.object({
  recipient: phone,
  mediaType: z.enum(["image", "video", "audio", "document"]),
  mediaId: z.string().regex(/^\d{1,64}$/),
  caption: z.string().min(1).max(1024).optional(),
  filename: z.string().min(1).max(240).optional(),
  replyTo,
}).strict().superRefine((value, ctx) => {
  if (value.filename && value.mediaType !== "document")
    ctx.addIssue({ code: "custom", message: "filename_only_for_documents" });
  if (value.caption && value.mediaType === "audio")
    ctx.addIssue({ code: "custom", message: "caption_unavailable_for_audio" });
});
export class WhatsAppBusinessProvider implements Provider {
  readonly manifest = {
    provider: "whatsapp-business",
    version: "1",
    transport: "whatsapp-business",
    qualification: "automated_only" as const,
    operations: [
      ...businessMediaOperations,
      { ...send, input: businessText },
      { ...send, name: "message.media", input: media },
      {
        name: "message.template",
        risk: "write" as const,
        scopes: ["messages"],
        input: z
          .object({ recipient: phone, name: address, language: address })
          .strict(),
        recipientKeys: ["recipient"],
      },
    ],
  };
  constructor(
    readonly graphVersion: string,
    readonly http: Http = fetch,
  ) {
    if (!/^v\d+\.\d+$/.test(graphVersion))
      throw new Error("meta_api_version_required");
  }
  async verify(c: Record<string, unknown>) {
    const phoneId = required(c, "phoneNumberId");
    if (!/^\d+$/.test(phoneId))
      throw new ConnectorError("phone_number_id_invalid");
    const data = await json(
      this.http,
      `https://graph.facebook.com/${this.graphVersion}/${phoneId}?fields=id,display_phone_number,verified_name`,
      "GET",
      required(c, "accessToken"),
    );
    if (data.id !== phoneId)
      throw new ConnectorError("sender_identity_unverified");
    return { accountId: data.id, scopes: ["messages"] };
  }
  async execute(
    name: string,
    raw: Record<string, unknown>,
    ctx: ProviderContext,
  ) {
    const spec = this.manifest.operations.find((o) => o.name === name);
    if (!spec) throw new ConnectorError("operation_unavailable");
    if (name.startsWith("media."))
      return businessMedia(this.http, this.graphVersion, name, raw, ctx);
    const a = spec.input.parse(raw) as any;
    // Meta enforces the service window and approved templates; rejected sends stay failures.
    const body: Record<string, unknown> = { messaging_product: "whatsapp", to: a.recipient };
    if (name === "message.send") {
      body.type = "text";
      body.text = { body: a.text };
    } else if (name === "message.media") {
      body.type = a.mediaType;
      body[a.mediaType] = { id: a.mediaId, ...(a.caption ? { caption: a.caption } : {}),
        ...(a.filename ? { filename: a.filename } : {}) };
    } else {
      body.type = "template";
      body.template = { name: a.name, language: { code: a.language } };
    }
    if (a.replyTo) body.context = { message_id: a.replyTo };
    const data = await json(
      this.http,
      `https://graph.facebook.com/${this.graphVersion}/${encodeURIComponent(required(ctx.credentials, "phoneNumberId"))}/messages`,
      "POST",
      required(ctx.credentials, "accessToken"),
      body,
      ctx.signal,
    );
    const providerId = data.messages?.[0]?.id;
    if (!providerId) throw new ConnectorError("send_receipt_missing", true);
    return { providerId, data: { providerId, delivery: "submitted" } };
  }
}
/** Connects to an independently installed mautrix bridge through Matrix Client-Server. */
export class MatrixMessagesProvider implements Provider {
  readonly manifest = {
    provider: "android-messages",
    version: "1",
    transport: "bridge-reported",
    qualification: "automated_only" as const,
    operations: [
      {
        ...send,
        name: "message.send",
        resourceKeys: ["recipient"],
        input: z
          .object({
            recipient: address,
            text,
            transport: z.enum(["rcs", "sms", "mms"]),
          })
          .strict(),
      },
      {
        ...send,
        name: "message.media",
        scopes: ["messages.media"],
        resourceKeys: ["recipient"],
        explicitResource: true,
        requiresReview: true,
        stagingKeys: ["contentBase64"],
        input: z
          .object({
            recipient: address,
            transport: z.enum(["rcs", "mms"]),
            filename: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}$/),
            contentType: z.enum([
              "image/png",
              "image/jpeg",
              "video/mp4",
              "audio/mpeg",
            ]),
            contentBase64: z.string().min(4).max(8_000_000),
          })
          .strict(),
      },
      {
        name: "message.history",
        risk: "read" as const,
        scopes: ["messages"],
        input: z.object({ roomId: address, from: address.optional() }).strict(),
        resourceKeys: ["roomId"],
      },
      {
        name: "message.changes",
        risk: "read" as const,
        scopes: ["messages"],
        resourceKeys: ["roomId"],
        explicitResource: true,
        input: z
          .object({
            roomId: address,
            since: z.string().min(1).max(5000).optional(),
          })
          .strict(),
      },
    ],
  };
  constructor(
    readonly origins: readonly string[],
    readonly http: Http = fetch,
  ) {}
  async verify(c: Record<string, unknown>) {
    const origin = localEndpoint(c, this.origins),
      who = await json(
        this.http,
        origin + "/_matrix/client/v3/account/whoami",
        "GET",
        required(c, "accessToken"),
      );
    if (typeof who.user_id !== "string" || !who.user_id.startsWith("@"))
      throw new ConnectorError("matrix_identity_unverified");
    if (typeof who.device_id !== "string" || who.device_id !== c.deviceId)
      throw new ConnectorError("matrix_device_unverified");
    const rooms = z
      .record(
        z.string().regex(/^![^\s:]+:[^\s]+$/),
        z
          .object({
            transport: z.enum(["rcs", "sms", "mms"]),
            owner: z.string(),
          })
          .strict(),
      )
      .parse(c.rooms);
    if (Object.keys(rooms).length === 0 || Object.keys(rooms).length > 100)
      throw new ConnectorError("matrix_rooms_invalid");
    for (const [room, binding] of Object.entries(rooms)) {
      if (binding.owner !== who.user_id)
        throw new ConnectorError("bridge_transport_unverified");
      await this.requireMembership(
        origin,
        required(c, "accessToken"),
        room,
        who.user_id,
      );
    }
    return {
      accountId: who.user_id,
      scopes: [
        "messages",
        ...(c.mediaEnabled === true ? ["messages.media"] : []),
      ],
    };
  }

  private async requireMembership(
    origin: string,
    token: string,
    room: string,
    accountId: string,
    signal?: AbortSignal,
  ) {
    const member = await json(
      this.http,
      `${origin}/_matrix/client/v3/rooms/${encodeURIComponent(room)}/state/m.room.member/${encodeURIComponent(accountId)}`,
      "GET",
      token,
      undefined,
      signal,
    );
    if (member.membership !== "join")
      throw new ConnectorError("matrix_room_not_joined");
  }
  async execute(
    name: string,
    raw: Record<string, unknown>,
    ctx: ProviderContext,
  ) {
    const spec = this.manifest.operations.find((o) => o.name === name);
    if (!spec) throw new ConnectorError("operation_unavailable");
    const a = spec.input.parse(raw) as any,
      origin = localEndpoint(ctx.credentials, this.origins);
    const room = a.roomId ?? a.recipient;
    // The recorded Google Messages transport is checked before any Matrix call.
    const bindings = ctx.credentials.rooms as
        Record<string, { transport: string; owner: string }> | undefined,
      binding = bindings?.[room];
    if (
      !binding ||
      binding.owner !== ctx.connection.accountId ||
      (a.transport !== undefined && binding.transport !== a.transport)
    )
      throw new ConnectorError("bridge_transport_unverified");
    const token = required(ctx.credentials, "accessToken"),
      current = await json(
        this.http,
        origin + "/_matrix/client/v3/account/whoami",
        "GET",
        token,
        undefined,
        ctx.signal,
      );
    if (
      current.user_id !== ctx.connection.accountId ||
      current.device_id !== required(ctx.credentials, "deviceId")
    )
      throw new ConnectorError("matrix_device_unverified");
    await this.requireMembership(
      origin,
      token,
      room,
      ctx.connection.accountId,
      ctx.signal,
    );
    if (name === "message.history") {
      const data = await json(
        this.http,
        origin +
          "/_matrix/client/v3/rooms/" +
          encodeURIComponent(a.roomId) +
          "/messages?dir=b&limit=50" +
          (a.from ? "&from=" + encodeURIComponent(a.from) : ""),
        "GET",
        token,
        undefined,
        ctx.signal,
      );
      return { data };
    }
    if (name === "message.changes") {
      const query = new URLSearchParams({
        timeout: "0",
        filter: JSON.stringify({
          presence: { types: [] },
          room: {
            rooms: [room],
            timeline: { types: ["m.room.message"], limit: 100 },
            state: { types: [] },
            ephemeral: { types: [] },
            account_data: { types: [] },
          },
        }),
      });
      if (a.since) query.set("since", a.since);
      const data = await json(
        this.http,
        origin + "/_matrix/client/v3/sync?" + query,
        "GET",
        token,
        undefined,
        ctx.signal,
      );
      return {
        data: {
          nextBatch: data.next_batch,
          roomOwner: ctx.connection.accountId,
          timeline: data.rooms?.join?.[room]?.timeline,
        },
      };
    }
    let content: Record<string, unknown> = { msgtype: "m.text", body: a.text };
    if (name === "message.media") {
      if (ctx.credentials.mediaEnabled !== true)
        throw new ConnectorError("matrix_media_not_enabled");
      const bytes = stagedMediaBytes(a.contentBase64);
      const uploaded = await binary(
        this.http,
        origin +
          "/_matrix/media/v3/upload?filename=" +
          encodeURIComponent(a.filename),
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": a.contentType,
          },
          body: new Uint8Array(bytes),
          signal: ctx.signal,
          maxBytes: 50000,
        },
      );
      let uri: unknown;
      try {
        uri = JSON.parse(uploaded.bytes.toString("utf8")).content_uri;
      } catch {}
      const matrixServer = ctx.connection.accountId.slice(
        ctx.connection.accountId.indexOf(":") + 1,
      );
      const prefix = "mxc://" + matrixServer + "/";
      if (
        typeof uri !== "string" ||
        !uri.startsWith(prefix) ||
        !/^[A-Za-z0-9_-]{1,250}$/.test(uri.slice(prefix.length))
      )
        throw new ConnectorError("matrix_media_receipt_invalid", true);
      await ctx.checkpoint?.({ matrixMediaUri: uri });
      const mediaType = String(a.contentType).split("/")[0];
      content = {
        msgtype: "m." + mediaType,
        body: a.filename,
        url: uri,
        info: { mimetype: a.contentType, size: bytes.length },
      };
    }
    const data = await json(
      this.http,
      origin +
        "/_matrix/client/v3/rooms/" +
        encodeURIComponent(a.recipient) +
        "/send/m.room.message/" +
        ctx.actionId,
      "PUT",
      token,
      content,
      ctx.signal,
    );
    if (!data.event_id)
      throw new ConnectorError("bridge_receipt_missing", true);
    return {
      providerId: data.event_id,
      data: {
        matrixEventId: data.event_id,
        transport: a.transport,
        delivery: "bridge_accepted_not_carrier_verified",
      },
    };
  }
}
export interface PersonalWhatsAppSession {
  accountId: string;
  ready(): boolean;
  send(recipient: string, text: string): Promise<{ id: string }>;
}
/** The session is supplied by a paired Baileys device helper, never a cloud credential impersonation. */
export class WhatsAppPersonalProvider implements Provider {
  readonly manifest = {
    provider: "whatsapp-personal",
    version: "1",
    transport: "whatsapp-web",
    qualification: "automated_only" as const,
    operations: [send],
  };
  constructor(
    readonly sessionFor: (sessionId: string) => PersonalWhatsAppSession,
  ) {}
  async verify(c: Record<string, unknown>) {
    const session = this.sessionFor(required(c, "sessionId"));
    if (!session.ready()) throw new ConnectorError("paired_device_offline");
    return { accountId: session.accountId, scopes: ["messages"] };
  }
  async execute(
    _name: string,
    a: Record<string, unknown>,
    ctx: ProviderContext,
  ) {
    if (_name !== "message.send")
      throw new ConnectorError("operation_unavailable");
    const input = sendSchema.parse(a),
      session = this.sessionFor(required(ctx.credentials, "sessionId"));
    if (!session.ready() || session.accountId !== ctx.connection.accountId)
      throw new ConnectorError("paired_device_unavailable");
    try {
      await ctx.beforeDispatch?.();
      const data = await session.send(input.recipient, input.text);
      if (!data.id) throw new ConnectorError("send_receipt_missing", true);
      return {
        providerId: data.id,
        data: { providerId: data.id, delivery: "submitted" },
      };
    } catch (e) {
      if (e instanceof ConnectorError) throw e;
      throw new ConnectorError("personal_send_uncertain", true);
    }
  }
}
