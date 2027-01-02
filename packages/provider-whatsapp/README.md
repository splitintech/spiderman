# @splitin/spiderman-provider-whatsapp

Spiderman provider-whatsapp adapter.

Development alpha `0.1.0-alpha.3`. Requires Node 24. Read the [repository setup and adapter qualification](https://github.com/splitintech/spiderman#readme) before use. Personal account ownership, approval and durable receipts are enforced by the shared core. No live provider or device qualification is claimed.

MIT; see LICENSE and THIRD_PARTY_NOTICES.md.

## Business media

`media.upload` stages reviewed file bytes and returns a Meta media ID. Use the ID with `message.media`, or use `media.download` and `media.delete` on the enrolled phone number. Inline transfers support files up to 6,000,000 bytes. Image uploads accept up to 5,000,000 bytes. The download checks Meta’s attachment origin, advertised size and SHA-256 digest. Signed status callbacks expose the latest delivery status and event ID on the original action’s `providerState`, including when the event arrives before the send response. A sender account and consented recipient are still required for end-to-end delivery acceptance. [Meta media API](https://whatsappbusiness.com/blog/media-messages-via-app/)
