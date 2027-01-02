# @splitin/spiderman-provider-plivo

Spiderman provider-plivo adapter.

Development alpha `0.1.0-alpha.3`. Requires Node 24. Read the [repository setup and adapter qualification](https://github.com/splitintech/spiderman#readme) before use. Personal account ownership, approval and durable receipts are enforced by the shared core. No live provider or device qualification is claimed.

MIT; see LICENSE and THIRD_PARTY_NOTICES.md.

The owner can configure `inboundRouting` when creating a webhook. Set `number` to the verified enrolled phone number and optionally supply a plain-text `greeting`, an `answerUrl`, or both. The HTTPS answer origin must be in `SPIDERMAN_ANSWER_ORIGINS`. A signed inbound answer request for that number receives the configured greeting and a POST redirect to the fixed answer application. Status notifications record events separately. After reconnecting the account, enroll a fresh route before switching the provider callback. Call recording and transcription require separate consent and approval. [Plivo XML](https://docs.plivo.com/docs/voice/xml/overview)
