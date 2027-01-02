import { z } from "zod";
import { ConnectorError } from "@splitin/spiderman-contracts";
import { json, type Http } from "@splitin/spiderman-provider-kit";

const grant = z
  .object({
    accountId: z.email(),
    accessToken: z.string().min(1).max(30000),
    expiresAt: z.number().int().positive(),
  })
  .strict();

export type ImapTokenBroker = (
  identity: {
    owner: string;
    connectionId: string;
    accountId: string;
    imapHost: string;
    smtpHost: string;
  },
  signal: AbortSignal,
) => Promise<z.infer<typeof grant>>;

export function imapTokenBroker(
  endpoint: string,
  token: string,
  http: Http = fetch,
): ImapTokenBroker {
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    token.length < 32
  )
    throw new ConnectorError("mail_broker_configuration_invalid");
  return async (identity, signal) => {
    let response: unknown;
    try {
      response = await json(http, url.href, "POST", token, identity, signal);
    } catch {
      throw new ConnectorError("mail_token_renewal_unavailable");
    }
    const parsed = grant.safeParse(response);
    if (!parsed.success) throw new ConnectorError("mail_broker_grant_invalid");
    return parsed.data;
  };
}
