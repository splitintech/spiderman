import { z } from "zod";
import {
  ConnectorError,
  type Connection,
  type Operation,
} from "@splitin/spiderman-contracts";
import type {
  Provider,
  ProviderContext,
  SyncSource,
} from "@splitin/spiderman-core";
import { required, stagedMediaBytes } from "@splitin/spiderman-provider-kit";
import {
  PersonalWhatsAppSessions,
  personalInboundKey,
} from "./personal-session.js";

const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
export class PairedWhatsAppProvider implements Provider {
  readonly manifest = {
    provider: "whatsapp-personal",
    version: "baileys-7.4.0",
    transport: "whatsapp-web",
    qualification: "automated_only" as const,
    operations: [
      {
        name: "message.send",
        risk: "write",
        scopes: ["messages"],
        resourceKeys: ["recipient"],
        explicitResource: true,
        recipientKeys: ["recipient"],
        requiresReview: true,
        input: z
          .object({ recipient: phone, text: z.string().min(1).max(10000) })
          .strict(),
      },
      {
        name: "message.media",
        risk: "write",
        scopes: ["messages"],
        resourceKeys: ["recipient"],
        explicitResource: true,
        recipientKeys: ["recipient"],
        requiresReview: true,
        stagingKeys: ["contentBase64"],
        input: z
          .object({
            recipient: phone,
            contentType: z.enum(["image/png", "image/jpeg"]),
            contentBase64: z.string().min(4).max(8_000_000),
            caption: z.string().max(1024).optional(),
          })
          .strict(),
      },
      {
        name: "message.catchUp",
        risk: "read",
        scopes: ["messages"],
        resourceKeys: ["peer"],
        explicitResource: true,
        input: z.object({ peer: phone }).strict(),
      },
    ] satisfies Operation[],
  };
  constructor(readonly sessions: PersonalWhatsAppSessions) {}

  async verify(credentials: Record<string, unknown>, owner?: string) {
    if (!owner) throw new ConnectorError("owner_required");
    const accountId = await this.sessions.identity(
      owner,
      required(credentials, "sessionId"),
    );
    return { accountId, scopes: ["messages"] };
  }
  async verifyResources(
    _credentials: Record<string, unknown>,
    resources: string[],
  ) {
    z.array(phone).max(100).parse(resources);
  }

  async execute(
    operation: string,
    raw: Record<string, unknown>,
    ctx: ProviderContext,
  ) {
    const spec = this.manifest.operations.find(
      (candidate) => candidate.name === operation,
    );
    if (!spec) throw new ConnectorError("operation_unavailable");
    const input = spec.input.parse(raw);
    const connection = ctx.connection;
    const sessionId = required(ctx.credentials, "sessionId");
    if (
      (await this.sessions.identity(connection.owner, sessionId)) !==
      connection.accountId
    )
      throw new ConnectorError("personal_paired_account_mismatch");
    let received = 0;
    return this.sessions.withDevice(
      connection.owner,
      sessionId,
      ctx.signal,
      async (device) => {
        await ctx.beforeDispatch?.();
        if ("peer" in input) {
          await device.catchUp();
          return { data: { received } };
        }
        const content =
          "contentBase64" in input
            ? {
                image: stagedMediaBytes(input.contentBase64),
                mimetype: input.contentType,
                caption: input.caption,
              }
            : { text: input.text };
        let providerId: string;
        try {
          providerId = await device.send(
            input.recipient,
            content,
            ctx.beforeDispatch,
          );
        } catch (error) {
          if (error instanceof ConnectorError) throw error;
          throw new ConnectorError("personal_send_uncertain", true);
        }
        return { providerId, data: { providerId, delivery: "submitted" } };
      },
      {
        onInbound: async (message) => {
          if (!connection.resources.includes(message.from)) return;
          await ctx.beforeDispatch?.();
          await this.sessions.engine.ingest(
            connection.owner,
            connection.id,
            personalInboundKey(message),
            "message.received",
            message,
            async (tx) => {
              const current = await tx.get<Connection>(
                "connection",
                connection.id,
              );
              if (
                current?.owner !== connection.owner ||
                current.revision !== connection.revision
              )
                throw new ConnectorError("connection_changed");
            },
          );
          received++;
        },
      },
    );
  }
}

export function personalWhatsAppSyncSource(): SyncSource {
  return {
    name: "whatsapp-personal.incoming",
    provider: "whatsapp-personal",
    request: (peer) => ({ operation: "message.catchUp", input: { peer } }),
    parse: () => ({ cursor: { drained: true }, events: [] }),
  };
}
