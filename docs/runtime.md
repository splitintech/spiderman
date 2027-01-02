# Durable runtime and workflow setup

This development source is not a qualified hosted service. All providers remain `automated_only`. Package installation, source tests, deployment and real provider acceptance are separate gates.

## Execution and account controls

All mutations use the command engine. Provider HTTP calls and non-HTTP mail/session adapters recheck the active grant before dispatch. A prior queue claim does not authorize work after revocation. Requests already handed to a provider cannot be recalled.

Operation defaults are resolved before input hashing. Human approval covers the displayed inputs, connection and revision. Reconnection verifies the same provider account, rotates credentials, removes standing rules and cancels pending work. Resource and limit edits invalidate pending commands. Created Drive files and workbooks become explicitly selected resources; a selected Drive folder permits creation only inside an authorized parent. Ordinary updates cannot trash files or cancel events.

`PATCH /v1/connections/{id}/resources` requires an explicit `resources` array. Omitting resources from reconnect preserves the existing selection. Connection limits include maximum queued commands, commands per minute, reserved call seconds per UTC day and optional configured cost estimates in micro-units. Reservations are conservative dispatch budgets, not provider billing statements. Set provider-side billing limits as appropriate for the account.

`GET /v1/doctor` checks owned credential availability and stored state. `doctor --probe` also verifies provider identity/scopes. A device that has not been probed is reported that way. `/live` reports process liveness; `/health` probes storage. `SPIDERMAN_REQUIRE_WORKER=true` additionally requires a recent worker heartbeat. `/v1/health` requires authentication.

To suspend a connector, stop its workers and start the API, workers and stdio runtimes with its provider ID in `SPIDERMAN_DISABLED_PROVIDERS`. Discovery marks it unavailable and workers leave its queued actions in place. Existing receipts stay readable. Reconcile uncertain dispatches before removing it from the list. If a related polling schedule reaches its retry limit during the outage, resume that schedule explicitly after restoring the provider.

## OAuth

Hosted browser authorization supports owner-bound, one-use browser state, PKCE, requested scope allowlists and incremental Google consent. An optional owned `connectionId` reconnects that identity. Provider identity is verified after token exchange.

For a BYO installed application:

```sh
spiderman connect oauth gmail --resources file-id
spiderman connect oauth outlook
spiderman connect oauth gmail --reconnect CONNECTION_ID
```

Supply the applicable `GOOGLE_CLIENT_ID` / `MICROSOFT_CLIENT_ID` and client secret, when required, through protected environment configuration. The CLI prints an authorization URL, listens on loopback, validates state/PKCE and submits credentials directly to the authenticated service. It does not ask for a Google or Microsoft account password.

## Incoming synchronization

Configure one schedule per account/source/resource using `sync create` and JSON on stdin:

```json
{
  "connectionId": "00000000-0000-4000-8000-000000000001",
  "source": "calendar.changes",
  "resource": "selected-calendar-id",
  "intervalSeconds": 60
}
```

Sources include `gmail.incoming`, `outlook.incoming`, `imap.incoming`, `calendar.changes`, `imessage.incoming` and broad-authorized `drive.changes`. Gmail and Graph use the `inbox` resource. IMAP uses the actual folder path. Calendar uses an authorized calendar ID. BlueBubbles polling uses a chat GUID explicitly selected on the connection. It stores each inbound message's GUID and timestamp and checks an overlapping recent window on later polls. Restart retains the cursor, and events deduplicate by the provider's message GUID.

Enroll BlueBubbles with administrator-confirmed `deviceBinding.computerId` and `deviceBinding.account` to pin the Mac and Messages account across relays. Add the replacement HTTPS relay to the operator allowlist before reconnecting the same account. To restore an offline spool, submit a `message.spool` read with the selected `chatGuid` and provider `messageIds`, then run `spiderman imessage-spool CONNECTION_ID ACTION_ID` on the completed read. The owner receives the deduplicated event IDs and any missing GUIDs.

`android-messages.incoming` scopes Matrix synchronization to one explicitly selected room. It retains the Matrix cursor and deduplicates events by their original IDs. A limited timeline emits a gap with the history token. An owner can inspect the same room's authorized history starting there. Media commands require `mediaEnabled` and a selected RCS/MMS room and return a Matrix acceptance receipt. [Matrix Client-Server specification](https://spec.matrix.org/latest/client-server-api/).

The worker persists each read command, cursor and event. Replayed events deduplicate by provider identity. Initial snapshots establish a cursor without copying personal history. Expired cursors produce an explicit gap event before a controlled bootstrap. Page budgets, backoff, pause/resume and blocked states bound recovery. A disconnected account cannot continue syncing.

Calendar recovery after an expired sync token emits a gap, loads the provider's replacement cursor across pages and publishes minimal event identity and revision evidence. Cancellation tombstones remain visible. The exported `CalendarBookingLinker` and human-authenticated `/v1/calendar-bookings` routes support one stable Calendar binding per host booking key. The host supplies the booking key, selected calendar and expected local revision. Use `spiderman booking bind`, `propose`, `get`, `settle`, `inspect` and `accept` for the same workflow. Approval uses `spiderman approve ACTION_ID --digest INPUT_DIGEST`. Provider ETag conflicts leave the event in place. Inspect a fresh provider read before accepting an outside edit, then apply the returned revision in the host's booking record. Product-specific booking UI, state writeback and a real Calendar grant still require host integration.

## Verified webhook ingress

Set `SPIDERMAN_WEBHOOK_ORIGIN` to the exact public HTTPS origin and create a route through the human-only `/v1/webhooks` API. Callback ownership comes from the stored route, never callback fields.

- WhatsApp business verifies Meta's raw-body HMAC, account phone-number ID and setup challenge token.
- RCS Business verifies the enrollment challenge and authenticated delivery payload before linking an event to its original action.
- Gmail verifies Google-signed push OIDC audience, service email and mailbox identity.
- Calendar verifies channel token, ID and bound resource ID.
- Outlook verifies the configured subscription ID and client state. Rich encrypted notifications are not supported.
- Device-helper callbacks use a separate HMAC and bounded timestamp window.
- Plivo verifies V3 form signatures against the configured public callback URL, rejects duplicate form keys/query parameters, and persists call events. Default inbound XML hangs up; an explicitly configured wait is bounded to 30 seconds. Provider auth tokens are not returned by route setup.

For owned-number Plivo routing, configure `inboundRouting.number` and a plain-text `greeting`, allowlisted HTTPS `answerUrl`, or both when creating the verified route. A signed incoming answer request for that enrolled number receives the requested greeting and a POST handoff to the configured answer endpoint. Status callbacks remain separate receipt events.

Bind subscription/resource IDs using `PATCH /v1/webhooks/{id}`. Persisted ingress wakes matching polling schedules. Acknowledgment follows durable writes. Provider subscriptions are managed through durable commands as described below. Cloud Pub/Sub topics, Google publisher permissions and push delivery OIDC configuration remain operator infrastructure prerequisites; this toolkit does not create a cloud project. Polling remains independently available.

## Provider subscriptions

Create a verified webhook route first, then use `subscriptions create` with JSON on stdin. `routeId` must belong to the same owner and connection. Sources are `gmail.watch`, `calendar.watch`, `drive.watch` and `outlook.mail`. Gmail/Outlook resource is `inbox`; Calendar uses a selected calendar ID. Drive requires explicit broad access (`*`) and an active change-feed schedule with a saved cursor.

```json
{"connectionId":"00000000-0000-4000-8000-000000000001","source":"gmail.watch","resource":"inbox","routeId":"00000000-0000-4000-8000-000000000002","topicName":"projects/your-project/topics/your-topic"}
```

The worker submits initial provisioning and renewals through the same action engine. Human approval is required unless an unexpired, usage-bounded standing rule covers the exact topic or callback destination. `mail.watch` rules require `inputEquals.topicName`; channel rules require `inputEquals.address` and the selected Calendar resource; Graph creation requires `inputEquals.notificationUrl`. Graph renewal rules pin the provider's exact `subscriptionId`. Secrets cannot become policy constraints and are hidden from previews. Account ownership, scopes and revocation are rechecked at dispatch.

Renewals run daily or earlier for short expirations. Exact request inputs are encrypted and persisted before command submission, so a restart cannot generate a different expiry under the same idempotency key. Unknown submissions are held and never repeated. Authentication failures block the schedule. `subscriptions pause` stops future work and cancels pending commands; already-dispatched requests cannot be recalled. Existing provider channels expire naturally; pause is not a provider-side unsubscribe. Disconnect immediately stops local processing and removes credentials and callback secrets. Reconnect/resource/limit edits also invalidate the enrolled callback revision; an owner must explicitly rebind or replace that route before processing resumes.

Gmail renewal follows [Google's daily watch guidance](https://developers.google.com/workspace/gmail/api/guides/push). Calendar/Drive create a new channel identity per renewal. Google channel overlap is handled by durable polling and event deduplication; the ingress accepts the current bound channel. Graph uses [subscription renewal](https://learn.microsoft.com/en-us/graph/api/subscription-update?view=graph-rest-1.0). Provider approval, public HTTPS delivery and real-account lifecycle acceptance remain unqualified.

## Uncertain outcomes

```sh
spiderman actions dead-letter
spiderman actions reconcile ACTION_ID
spiderman actions inspect ACTION_ID
```

Reconciliation submits a read command. Gmail matches stable Message-ID evidence in Sent; IMAP additionally requires an explicit Sent-folder resource and exact sender/recipient evidence. Graph uses the immutable draft checkpoint and verifies the sent message. Calendar requires its exact action marker on the linked provider event. Inconclusive evidence leaves the mutation uncertain; it never causes another send. Receipt recovery can be unavailable after cached evidence inputs expire.

## Voice Studio

`voice create` accepts an owned Ozzy connection, reference fields, optional script, required idempotency key and optional originating connection/recipient. The durable coordinator follows enrollment, audition submission, job completion, artifact retrieval, human activation approval, speech generation and owned delivery.

Enrollment, audition, activation and generation are separate approved commands unless a permitted bounded rule applies. Activation always needs explicit approval. Audition artifacts are retrievable before activation is proposed. Job/voice identity and artifact checksum/size are checked when supplied by Ozzy. Interrupted workflows resume from stored action/job identities. Unknown outcomes are held.

`GET /v1/artifacts/{actionId}` requires the artifact owner's authentication. Binary staging expires after one hour. An originating iMessage connection can receive a supported audio attachment through its own approved command. For channels supporting text but not attachment delivery, `SPIDERMAN_ARTIFACT_BASE_URL` may point to an owner-authenticated artifact gateway; the resulting link contains no credential. Without a supported channel/link, the artifact is available for manual retrieval and delivery is explicitly marked manual.

Cancellation stops future workflow steps and pending commands; it does not erase already-created provider voices or undo delivered audio. No live conversational voice agent is included.

## Provider details

Gmail structured composition uses the reusable MIT MIME module, with Unicode headers, text/HTML alternatives, bounded attachments, replies, forwards and editable drafts. Raw MIME sends must match the approved recipient list and primary account sender. Structured messages can use an explicitly reviewed alias that Google reports as accepted for the connected account.

IMAP exposes folders/capabilities, bounded attachments, cursor polling, drafts, flags and moves. UID validity is required for UID-based mutations. Known Google/Microsoft hosts require the native OAuth connector. Custom servers may use `authType: "oauth2"`, `username` and a broker-supplied `accessToken`; optional `expiresAt` is an epoch-millisecond expiry. Tokens are not refreshed by an arbitrary endpoint supplied in credentials. Rotate through owner-authorized reconnect or a trusted credential broker. Native Google/Microsoft hosts still require their direct OAuth connectors. The TLS/authentication mapping follows [ImapFlow](https://imapflow.com/docs/api/imapflow-client/) and [Nodemailer](https://nodemailer.com/smtp/oauth2). Sent reconciliation requires an identified Sent folder and exact action Message-ID, sender and recipient evidence. It never repeats SMTP and proves a recorded Sent copy, not recipient delivery. Servers which do not store sent mail can leave the outcome inconclusive. Broader server qualification remains open.

The trusted custom broker receives a POST with `owner`, `connectionId`, `accountId`, `imapHost` and `smtpHost` and must enforce the owner's current grant. Return `accountId`, `accessToken` and a future epoch-millisecond `expiresAt`. The worker obtains and verifies the replacement before it persists the grant or dispatches the reviewed action. This path uses the operator's fixed HTTPS endpoint and sends no prior access token.

Graph sends require `Mail.Send` and `Mail.ReadWrite`: a draft is created under an immutable ID, sent and confirmed. Missing confirmation leaves an uncertain outcome. Forward/reply recipients are explicit. Draft edits use a precondition. Graph `Mail.ReadWrite` also enables read capabilities. Alias compatibility remains subject to provider authorization and qualification.

Drive supports bounded binary download, supported exports, multipart upload, folder listing and conditional moves. Exact resource policies do not infer arbitrary folder descendants or replace provider authorization.

Sheets supports discovery, workbook and sheet creation, bounded structural batches, range reads, writes, append and export. Read an overwrite's exact range using `valueRenderOption: "FORMULA"` and supply that result as `expectedValues`. A detected mismatch ends the action and a fresh proposal requires review. Every overwrite needs explicit human approval and acknowledgment of the remaining race between the final comparison and the write.

Calendar validates all-day dates, offset timestamps, IANA zones and recurrence requirements. Event updates/deletion use provider preconditions. Recurrence instance reads and cancellation change events are distinct.

Plivo verifies a configured caller number under the account and defaults destination prefixes to North American Numbering Plan `+1`. Explicitly configured prefixes, call duration and per-account budgets constrain dispatch. Playback and transfer URLs require operator allowlists. Recording start requires explicit opt-in, consent and approval. `call.transcribe` requires a separately enabled transcription setting, selected call, verified recording identity, consent and human approval. `call.transcription` reads the provider result for the matching recording. [Plivo recording and transcription API](https://docs.plivo.com/docs/voice/api/recordings).

With `SPIDERMAN_WHATSAPP_PERSONAL=true`, an operator sharing the local profile can run `spiderman whatsapp-personal pair` and pass `{"phone":"+15551234567","resources":["+15551234568"]}` on stdin using their own consenting account and peer. Enter the CLI's one-time code on the phone's linked-device screen. The pinned Baileys 7.4.0 helper persists authentication to the owner’s encrypted store. `whatsapp-personal list` shows owned sessions. If the pairing was saved before the connection was created, use `whatsapp-personal connect SESSION_ID` with `resources` on stdin. Supply `connectionId` to reconnect an existing broker record. Use `whatsapp-personal unpair SESSION_ID` to withdraw the connection, sign out the linked device and delete its authentication state. If the API is unreachable during sign-out, the broker stays disconnected and the operator can retry unpairing or revoke the linked device on the phone.

Enable `whatsapp-personal.incoming` for a selected E.164 peer to drain the paired account's pending messages and retain owned metadata. The helper supports reviewed text and image submissions to selected direct peers. A physical phone, provider delivery and supported linked-device behavior remain acceptance checks. [Baileys connection and pairing API](https://baileys.wiki/api-reference/connection).

## Contracts and installation

OpenAPI and the Python API/model modules are generated from the contracts package. A compatibility check retains the prior v1 request shapes/routes and verifies every local OpenAPI reference. Provider operation changes within this alpha include stronger explicit send/trash/concurrency requirements; inspect current capability input schemas before calling.

Each generated npm archive bundles its internal MIT Spiderman module closure and declares public external dependencies. Build the wheel with `python3 -m pip wheel --no-deps ./python --wheel-dir artifacts/python` before `npm run test:install`. The smoke test uses a fresh project for each archive, launches the packaged CLI against a separate API and worker, and imports the Python SDK from an isolated wheel installation. A separate cross-package install test verifies authorization and error identity across installed module copies. Archive inspection checks allowed contents, notices and digests. Registry publication and hosted acceptance remain release gates.
