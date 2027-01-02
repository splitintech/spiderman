import { z } from "zod";
import { ConnectorError, type Operation } from "@splitin/spiderman-contracts";
import {
  digest,
  type Provider,
  type ProviderContext,
} from "@splitin/spiderman-core";
import {
  json,
  binary,
  required,
  localEndpoint,
  type Http,
} from "@splitin/spiderman-provider-kit";
import { relayMessage } from "./sources.js";
const deviceBinding = z
  .object({
    computerId: z.string().trim().min(1).max(512),
    account: z.string().trim().min(1).max(512),
  })
  .strict();
const guid = z.string().regex(/^iMessage;[-+];.{1,250}$/);
export class IMessageProvider implements Provider {
  readonly manifest = {
    provider: "imessage",
    version: "bluebubbles-1.9.12",
    transport: "imessage",
    qualification: "automated_only" as const,
    operations: [
      {
        name: "message.attachment",
        risk: "write",
        scopes: ["messages"],
        recipientKeys: ["recipient"],
        resourceKeys: ["recipient"],
        stagingKeys: ["contentBase64"],
        input: z
          .object({
            recipient: guid,
            contentBase64: z.string().min(1).max(8_000_000),
            contentType: z.enum([
              "audio/wav",
              "audio/mpeg",
              "audio/mp4",
              "audio/ogg",
              "image/jpeg",
              "image/png",
              "application/pdf",
            ]),
            filename: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}$/),
          })
          .strict(),
      },
      {
        name: "message.send",
        risk: "write",
        scopes: ["messages"],
        input: z
          .object({ recipient: guid, text: z.string().min(1).max(10000) })
          .strict(),
        recipientKeys: ["recipient"],
        resourceKeys: ["recipient"],
      },
      {
        name: "message.spool",
        risk: "read",
        scopes: ["messages"],
        explicitResource: true,
        input: z
          .object({
            chatGuid: guid,
            messageIds: z
              .array(z.string().regex(/^[A-Za-z0-9_-]{1,160}$/))
              .min(1)
              .max(25),
          })
          .strict(),
        resourceKeys: ["chatGuid"],
      },
      {
        name: "message.history",
        risk: "read",
        scopes: ["messages"],
        input: z
          .object({
            chatGuid: guid,
            after: z.number().int().optional(),
            offset: z.number().int().min(0).default(0),
          })
          .strict(),
        resourceKeys: ["chatGuid"],
      },
      {
        name: "message.changes",
        risk: "read",
        scopes: ["messages"],
        explicitResource: true,
        input: z
          .object({
            chatGuid: guid,
            after: z.number().int().nonnegative().optional(),
            offset: z.number().int().nonnegative().default(0),
          })
          .strict(),
        resourceKeys: ["chatGuid"],
      },
    ] satisfies Operation[],
  };
  constructor(
    readonly origins: readonly string[],
    readonly http: Http = fetch,
  ) {}
  url(c: Record<string, unknown>, path: string) {
    return (
      localEndpoint(c, this.origins) +
      path +
      "?password=" +
      encodeURIComponent(required(c, "password"))
    );
  }
  verify(c: Record<string, unknown>) {
    return this.verifyRelay(c);
  }
  private async verifyRelay(c: Record<string, unknown>, signal?: AbortSignal) {
    const response = await json(
      this.http,
      this.url(c, "/api/v1/server/info"),
      "GET",
      undefined,
      undefined,
      signal,
    );
    if (!response.data) throw new ConnectorError("relay_unavailable");
    const account =
      String(response.data.os_version ?? "") +
      ":" +
      String(response.data.server_version ?? "");
    if (account === ":") throw new ConnectorError("relay_version_unverified");
    if (c.deviceBinding !== undefined) {
      const expected = deviceBinding.parse(c.deviceBinding);
      const account = expected.account.toLowerCase();
      if (
        expected.computerId !== response.data.computer_id ||
        typeof response.data.detected_imessage !== "string" ||
        response.data.detected_imessage.trim().toLowerCase() !== account
      )
        throw new ConnectorError("relay_device_account_mismatch");
      return {
        accountId: "bluebubbles:" + digest([expected.computerId, account]),
        scopes: ["messages"],
      };
    }
    return { accountId: localEndpoint(c, this.origins), scopes: ["messages"] };
  }
  async execute(
    name: string,
    raw: Record<string, unknown>,
    ctx: ProviderContext,
  ) {
    const spec = this.manifest.operations.find((o) => o.name === name);
    if (!spec) throw new ConnectorError("operation_unavailable");
    const a = spec.input.parse(raw) as any;
    if (
      (name === "message.changes" || name === "message.spool") &&
      !ctx.connection.resources.includes(a.chatGuid)
    )
      throw new ConnectorError("explicit_chat_required");
    if (
      ctx.credentials.deviceBinding !== undefined &&
      (await this.verifyRelay(ctx.credentials, ctx.signal)).accountId !==
        ctx.connection.accountId
    )
      throw new ConnectorError("relay_device_account_mismatch");
    if (name === "message.spool") {
      const messages: z.infer<typeof relayMessage>[] = [],
        missingIds: string[] = [];
      for (const id of new Set<string>(a.messageIds)) {
        let row;
        try {
          const url = this.url(
            ctx.credentials,
            "/api/v1/message/" + encodeURIComponent(id),
          );
          row = (
            await json(
              this.http,
              url + "&with=chats,attachments",
              "GET",
              undefined,
              undefined,
              ctx.signal,
            )
          ).data;
        } catch (error) {
          if (
            !(error instanceof ConnectorError) ||
            error.code !== "provider_http_404"
          )
            throw error;
          missingIds.push(id);
          continue;
        }
        if (
          row?.guid !== id ||
          row.isFromMe !== false ||
          !Array.isArray(row.chats) ||
          !row.chats.some(
            (chat: { guid?: string } | null) => chat?.guid === a.chatGuid,
          )
        )
          throw new ConnectorError("spool_message_outside_chat");
        messages.push(relayMessage.parse(row));
      }
      return { data: { chatGuid: a.chatGuid, messages, missingIds } };
    }
    if (name === "message.attachment") {
      const bytes = Buffer.from(a.contentBase64, "base64");
      if (!bytes.length || bytes.length > 6_000_000)
        throw new ConnectorError("attachment_size_invalid");
      const form = new FormData();
      form.append("chatGuid", a.recipient);
      form.append("tempGuid", ctx.actionId);
      form.append("name", a.filename);
      form.append("method", "apple-script");
      form.append(
        "attachment",
        new Blob([bytes], { type: a.contentType }),
        a.filename,
      );
      const response = await binary(
        this.http,
        this.url(ctx.credentials, "/api/v1/message/attachment"),
        { method: "POST", body: form, signal: ctx.signal, maxBytes: 1_000_000 },
      );
      let data: any;
      try {
        data = JSON.parse(response.bytes.toString("utf8"));
      } catch {
        throw new ConnectorError("send_receipt_invalid", true);
      }
      if (!data.data?.guid)
        throw new ConnectorError("send_receipt_missing", true);
      return { providerId: data.data.guid, data };
    }
    const body =
      name === "message.send"
        ? {
            chatGuid: a.recipient,
            tempGuid: ctx.actionId,
            message: a.text,
            method: "apple-script",
          }
        : {
            chatGuid: a.chatGuid,
            after: a.after,
            offset: a.offset,
            limit:
              name === "message.changes" && a.after === undefined ? 1 : 100,
            sort:
              name === "message.changes" && a.after === undefined
                ? "DESC"
                : "ASC",
            with:
              name === "message.changes"
                ? ["handle", "chats", "attachments"]
                : ["handle"],
          };
    const data = await json(
      this.http,
      this.url(
        ctx.credentials,
        name === "message.send"
          ? "/api/v1/message/text"
          : "/api/v1/message/query",
      ),
      "POST",
      undefined,
      body,
      ctx.signal,
    );
    if (name === "message.send" && !data.data?.guid)
      throw new ConnectorError("send_receipt_missing", true);
    return { providerId: data.data?.guid, data };
  }
}
