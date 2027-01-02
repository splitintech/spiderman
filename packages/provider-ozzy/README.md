# @splitin/spiderman-provider-ozzy

Spiderman provider-ozzy adapter.

Development alpha `0.1.0-alpha.3`. Requires Node 24. Read the [repository setup and adapter qualification](https://github.com/splitintech/spiderman#readme) before use. Personal account ownership, approval and durable receipts are enforced by the shared core. No live provider or device qualification is claimed.

MIT; see LICENSE and THIRD_PARTY_NOTICES.md.

A channel-initiated workflow can send `sourceEventId` in the existing `POST /v1/voice` request. Supply the durable ID of an incoming message from an explicitly selected iMessage chat, Android room, WhatsApp Business contact or RCS Business sender. The broker resolves the destination from that owner's stored message and enrolled connection. The source event and connection revision persist with the workflow. Changing or disconnecting the channel stops further processing. Each enrollment, activation and delivery still follows the normal review policy. An uncertain action stays paused until reconciliation confirms the original action; a worker restart resumes that same step.

A host initiating a workflow directly may supply an explicit `origin` instead. Use one origin method per request.
