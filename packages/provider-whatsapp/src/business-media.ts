import { createHash } from "node:crypto";
import { z } from "zod";
import { ConnectorError, type Operation } from "@splitin/spiderman-contracts";
import type { ProviderContext } from "@splitin/spiderman-core";
import {
  binary,
  json,
  required,
  stagedMediaBytes,
  type Http,
} from "@splitin/spiderman-provider-kit";

const mediaId = z.string().regex(/^\d{1,64}$/);
const reference = z.object({ mediaId }).strict();
const upload = z
  .object({
    filename: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[^/\\\x00-\x1f\x7f]+$/),
    contentType: z.enum([
      "image/jpeg",
      "image/png",
      "application/pdf",
      "text/plain",
      "audio/mpeg",
      "audio/ogg",
      "video/mp4",
    ]),
    contentBase64: z.string().min(4).max(8_000_000),
  })
  .strict();

export const businessMediaOperations: Operation[] = [
  {
    name: "media.upload",
    risk: "write",
    scopes: ["messages"],
    input: upload,
    stagingKeys: ["contentBase64"],
  },
  {
    name: "media.download",
    risk: "read",
    scopes: ["messages"],
    input: reference,
    resourceKeys: ["mediaId"],
  },
  {
    name: "media.delete",
    risk: "destructive",
    scopes: ["messages"],
    input: reference,
    resourceKeys: ["mediaId"],
  },
];

export async function businessMedia(
  http: Http,
  version: string,
  name: string,
  raw: Record<string, unknown>,
  ctx: ProviderContext,
) {
  const phone = required(ctx.credentials, "phoneNumberId");
  const token = required(ctx.credentials, "accessToken");
  const graph = "https://graph.facebook.com/" + version;
  if (name === "media.upload") {
    const input = upload.parse(raw);
    const bytes = stagedMediaBytes(
      input.contentBase64,
      input.contentType.startsWith("image/") ? 5_000_000 : 6_000_000,
    );
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set(
      "file",
      new Blob([new Uint8Array(bytes)], { type: input.contentType }),
      input.filename,
    );
    const result = await json(
      http,
      graph + "/" + encodeURIComponent(phone) + "/media",
      "POST",
      token,
      form,
      ctx.signal,
    );
    if (!mediaId.safeParse(result?.id).success)
      throw new ConnectorError("media_upload_receipt_missing", true);
    return {
      providerId: result.id as string,
      data: { mediaId: result.id, uploaded: true },
    };
  }
  const { mediaId: id } = reference.parse(raw);
  const url =
    graph + "/" + id + "?phone_number_id=" + encodeURIComponent(phone);
  if (name === "media.delete") {
    const result = await json(
      http,
      url,
      "DELETE",
      token,
      undefined,
      ctx.signal,
    );
    if (result?.success !== true)
      throw new ConnectorError("media_delete_receipt_missing", true);
    return { providerId: id, data: { mediaId: id, deleted: true } };
  }
  const meta = await json(http, url, "GET", token, undefined, ctx.signal);
  if (
    meta?.id !== id ||
    typeof meta.url !== "string" ||
    typeof meta.mime_type !== "string"
  )
    throw new ConnectorError("media_reference_invalid");
  // Meta's attachment endpoint requires a bearer token. Only send it to the documented origin.
  const asset = URL.parse(meta.url);
  if (
    !asset ||
    asset.origin !== "https://lookaside.fbsbx.com" ||
    asset.username ||
    asset.password ||
    !asset.pathname.startsWith("/whatsapp_business/attachments/")
  )
    throw new ConnectorError("media_download_origin_invalid");
  if (
    !Number.isSafeInteger(meta.file_size) ||
    meta.file_size <= 0 ||
    meta.file_size > 6_000_000
  )
    throw new ConnectorError("media_size_invalid");
  const file = await binary(http, asset.href, {
    headers: { Authorization: "Bearer " + token },
    signal: ctx.signal,
    maxBytes: meta.file_size,
  });
  const hexDigest = createHash("sha256").update(file.bytes).digest("hex");
  if (
    file.bytes.length !== meta.file_size ||
    (meta.sha256 !== hexDigest &&
      meta.sha256 !== Buffer.from(hexDigest, "hex").toString("base64"))
  )
    throw new ConnectorError("media_content_mismatch");
  return {
    data: {
      mediaId: id,
      contentType: meta.mime_type,
      contentBase64: file.bytes.toString("base64"),
      sha256: hexDigest,
    },
  };
}
