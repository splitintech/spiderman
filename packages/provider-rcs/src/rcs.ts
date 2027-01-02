import { z } from "zod";
import { ConnectorError, type Operation } from "@splitin/spiderman-contracts";
import type { Provider, ProviderContext } from "@splitin/spiderman-core";
import { json, required, stagedMediaBytes, type Http } from "@splitin/spiderman-provider-kit";
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const file = z.string().regex(/^files\/[A-Za-z0-9._~-]{1,512}$/);
// The broker supplies an action digest. Google requires a stable UUID for retries.
function messageUuid(actionId: string): string {
  if (!/^[0-9a-f]{32,64}$/i.test(actionId)) throw new ConnectorError("rcs_action_id_invalid");
  const hex = actionId.slice(0, 32).toLowerCase();
  const variant = (8 | (parseInt(hex[16]!, 16) & 3)).toString(16);
  return [hex.slice(0, 8), hex.slice(8, 12), "8" + hex.slice(13, 16), variant + hex.slice(17, 20), hex.slice(20)].join("-");
}
const upload = z.object({
  contentType: z.enum(["image/jpeg", "image/png", "image/gif", "audio/mpeg", "audio/ogg", "video/mp4", "video/webm", "application/pdf"]),
  contentBase64: z.string().min(4).max(8_000_000),
}).strict();
/** Google RCS for Business. OAuth service-account tokens are supplied by a credential broker. */
export class RcsBusinessProvider implements Provider {
  readonly manifest = {
    provider: "rcs-business",
    version: "1",
    transport: "rcs-business",
    qualification: "automated_only" as const,
    operations: [
      {
        name: "message.capability",
        risk: "read",
        scopes: ["rcs"],
        input: z.object({ recipient: phone }).strict(),
        recipientKeys: ["recipient"],
      },
      { name: "media.upload", risk: "write", scopes: ["rcs"], input: upload, stagingKeys: ["contentBase64"] },
      { name: "message.media", risk: "write", scopes: ["rcs"],
        input: z.object({ recipient: phone, fileName: file, thumbnailName: file.optional() }).strict(),
        recipientKeys: ["recipient"] },
      {
        name: "message.send",
        risk: "write",
        scopes: ["rcs"],
        input: z
          .object({ recipient: phone, text: z.string().min(1).max(3072) })
          .strict(),
        recipientKeys: ["recipient"],
      },
    ] satisfies Operation[],
  };
  constructor(readonly http: Http = fetch) {}
  async verify(c: Record<string, unknown>) {
    const agent = required(c, "agentId");
    if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,199}(?:@rbm\.goog)?$/.test(agent))
      throw new ConnectorError("rcs_agent_invalid");
    const brand = required(c, "brandId");
    const data = await json(
      this.http,
      "https://businesscommunications.googleapis.com/v1/brands/" +
        encodeURIComponent(brand) +
        "/agents/" +
        encodeURIComponent(agent),
      "GET",
      required(c, "accessToken"),
    );
    if (data.name !== "brands/" + brand + "/agents/" + agent) throw new ConnectorError("rcs_agent_unverified");
    return { accountId: data.name, scopes: ["rcs"] };
  }
  async execute(
    name: string,
    raw: Record<string, unknown>,
    ctx: ProviderContext,
  ) {
    const spec = this.manifest.operations.find((o) => o.name === name);
    if (!spec) throw new ConnectorError("operation_unavailable");
    const agent = encodeURIComponent(required(ctx.credentials, "agentId")),
      token = required(ctx.credentials, "accessToken");
    if (name === "media.upload") {
      const a = upload.parse(raw);
      const bytes = stagedMediaBytes(a.contentBase64);
      const data = await json(this.http,
        "https://rcsbusinessmessaging.googleapis.com/upload/v1/files?agentId=" + agent,
        "POST", token, new Blob([new Uint8Array(bytes)], { type: a.contentType }), ctx.signal
      );
      if (!file.safeParse(data?.name).success) throw new ConnectorError("media_upload_receipt_missing", true);
      return { providerId: data.name as string, data: { fileName: data.name, uploaded: true } };
    }
    const a = spec.input.parse(raw) as {recipient: string; text?: string; fileName?: string; thumbnailName?: string},
      base =
        "https://rcsbusinessmessaging.googleapis.com/v1/phones/" +
        encodeURIComponent(a.recipient);
    if (name === "message.capability") {
      try {
        const capabilities = await json(this.http, base + "/capabilities?agentId=" + agent, "GET", token, undefined, ctx.signal);
        return { data: { ...capabilities, reachable: true } };
      } catch (error) {
        if (error instanceof ConnectorError && error.code === "provider_http_404")
          return { data: { reachable: false, features: [] } };
        throw error;
      }
    }
    const contentMessage = name === "message.media"
      ? { uploadedRbmFile: { fileName: a.fileName, ...(a.thumbnailName ? { thumbnailName: a.thumbnailName } : {}) } }
      : { text: a.text };
    const data = await json(
      this.http,
      base + "/agentMessages?agentId=" + agent + "&messageId=" + messageUuid(ctx.actionId),
      "POST",
      token,
      { contentMessage },
      ctx.signal,
    );
    if (!data.name) throw new ConnectorError("rcs_receipt_missing", true);
    return {
      providerId: data.name,
      data: {
        providerId: data.name,
        transport: "rcs-business",
        delivery: "submitted",
      },
    };
  }
}
