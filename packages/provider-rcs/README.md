# @splitin/spiderman-provider-rcs

Spiderman provider-rcs adapter.

Development alpha `0.1.0-alpha.3`. Requires Node 24. Read the [repository setup and adapter qualification](https://github.com/splitintech/spiderman#readme) before use. Personal account ownership, approval and durable receipts are enforced by the shared core. No live provider or device qualification is claimed.

MIT; see LICENSE and THIRD_PARTY_NOTICES.md.

## Media, capability changes and delivery

Use `message.capability` to check the recipient, `media.upload` to stage reviewed bytes, and `message.media` to send the resulting `files/…` reference. Inline uploads accept up to 6,000,000 bytes. A provider 404 on capability lookup returns `reachable: false`. Media and text submissions use a stable per-action message UUID. [Google file API](https://developers.google.com/business-communications/rcs-business-messaging/reference/rest/v1/files/create) · [Google message format](https://developers.google.com/business-communications/rcs-business-messaging/reference/rest/v1/phones.agentMessages)

Create a webhook for the enrolled RCS connection. Configure its HTTPS URL and the returned client token in the RCS console. Endpoint verification and signed message callbacks are checked separately. Matched-agent incoming messages, delivery/read events and expiry notifications are persisted before acknowledgement, with replay deduplication. Inspect the original action to see its delivery status and event ID. Brand approval, an onboarded sender and a supported test device remain operator steps. [Google webhook guide](https://developers.google.com/business-communications/rcs-business-messaging/guides/integrate/webhooks)
