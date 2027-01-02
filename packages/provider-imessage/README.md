# @splitin/spiderman-provider-imessage

Spiderman provider-imessage adapter.

Development alpha `0.1.0-alpha.3`. Requires Node 24. Read the [repository setup and adapter qualification](https://github.com/splitintech/spiderman#readme) before use. Personal account ownership, approval and durable receipts are enforced by the shared core. No live provider or device qualification is claimed.

MIT; see LICENSE and THIRD_PARTY_NOTICES.md.

For relay migration, supply the administrator-confirmed `deviceBinding.computerId` and `deviceBinding.account` with the relay endpoint and password. Each dispatch verifies the Mac and Messages account against the relay's server information. Enroll the replacement HTTPS origin before reconnecting the same connection. A legacy endpoint-only connection retains its original identity.

Enable `imessage.incoming` for an explicitly enrolled chat. To recover an offline spool, submit a `message.spool` read through `spiderman actions submit` with that `chatGuid` and up to 25 provider `messageIds`. When the action succeeds, run `spiderman imessage-spool CONNECTION_ID ACTION_ID` as the owner. The broker confirms chat membership and incoming direction at the relay, then returns deduplicated event IDs and any missing GUIDs. The owner can inspect events through the normal authorized API. [BlueBubbles server v1.9.12](https://github.com/BlueBubblesApp/bluebubbles-server/tree/v1.9.12)
