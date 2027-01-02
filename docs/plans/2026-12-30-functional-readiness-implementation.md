# spiderman implementation and acceptance plan

30 December 2026 · Proposed work · [Functional readiness audit](https://github.com/splitintech/spiderman/blob/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e/docs/audits/2026-12-30-functional-readiness.md) · [Planning baseline](https://github.com/splitintech/spiderman/commit/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e).

**Starting point.** Development alpha. Agent and connector workflow verified with a simulated upstream. Live connector acceptance remains open.

**Accountable roles.** The broker maintainer owns CLI, HTTP/MCP, worker, stores and release artifacts. The adapter maintainer and an authorised account/device owner qualify each connector.

**Prepare before starting.** Use Node 24, a clean consumer environment, disposable SQLite and PostgreSQL stores and two isolated agent identities. Line up a test upstream for each connector individually. Use the existing development PR as the starting point.

## Remaining audit items

| Audited workflow | Open work recorded in the audit | Steps |
| --- | --- | --- |
| Install and enrol | Provider grants, device pairing and human approval belong to the host or operator. A public checkout supplies none of those credentials. | 1, 2, 5, 6, 7 |
| Connect an agent | Configure the stdio launch command or an authenticated remote MCP URL in the agent. The host must bind each request to the correct principal. | 2, 3, 7 |
| Read and write | This qualifies the interfaces and queue on loopback. It leaves carrier delivery, account ownership, live webhooks and third-party policy approval open. | 3, 4, 5, 6 |
| Storage and restart | A production operator still needs a restore drill, worker restart/reconciliation and multi-user isolation evidence for their installation. | 4, 7 |

The public version queries returned [@splitin/spiderman-cli@0.1.0-alpha.1](https://registry.npmjs.org/@splitin%2Fspiderman-cli/0.1.0-alpha.1) (HTTP 404), [@splitin/spiderman-mcp@0.1.0-alpha.1](https://registry.npmjs.org/@splitin%2Fspiderman-mcp/0.1.0-alpha.1) (HTTP 404), [@splitin/spiderman-sdk@0.1.0-alpha.1](https://registry.npmjs.org/@splitin%2Fspiderman-sdk/0.1.0-alpha.1) (HTTP 404), [splitin-spiderman@0.1.0a1](https://pypi.org/pypi/splitin-spiderman/0.1.0a1/json) (HTTP 404). The release steps below use those results as the starting point.

## Implementation sequence

### 1. Reconcile default source, the draft and release CI

Compare [draft PR #1](https://github.com/splitintech/spiderman/pull/1) with the audited default for package isolation, OAuth/MIME, durable subscriptions, polling, reconciliation and voice artifacts. Re-run the default’s failing dependency gate on the proposed candidate. Update affected dependencies through supported versions, rerun protocol/browser/database suites and record what can merge independently.

**Acceptance.** The integration and dependency gates pass on the exact candidate. The release checklist identifies which draft capabilities reached the default branch and which still require implementation.

### 2. Make agent installation repeatable

Pack the CLI, MCP, SDK and their dependencies, build the Python wheel and install each advertised entry point outside the monorepo with no linked paths. Test local initialization, credential provisioning, API startup and separate worker startup. Publish the verified alpha versions to the intended owned registry channels, or label source installation explicitly until publication.

**Acceptance.** A new user following the stated installation method can start the service and worker. A clean registry install is evidenced separately for every package advertised as published.

### 3. Prove both agent transports and the trust boundary

Connect a real supported client through local stdio and an authenticated remote client through /v1/mcp. Use the five supported tools to enumerate connections/capabilities, propose a read, inspect its result, request a write, and check the held state before human approval. Repeat with a disjoint principal, an expired grant and revoked scopes.

**Acceptance.** Both clients see only their own scoped resources. The separate worker executes one reviewed payload and the agent can locate its durable receipt after reconnect. Enrolment and approval remain under the trusted host.

### 4. Complete persistence and reconciliation

Exercise each supported store with concurrent workers, restarts before and after an upstream acceptance, duplicate callbacks, expired cursors, subscription renewal and expired/revoked credentials. Back up and restore into a separate instance with the correct operator-managed key. For uncertain writes, query durable/upstream evidence before allowing replay.

**Acceptance.** The SQLite and PostgreSQL runs preserve action identity, ownership and cursor position. One approved action produces at most one intended write and ambiguous outcomes surface for reconciliation.

### 5. Complete account and document adapters

Use the mail, Drive, Sheets and Calendar rows below as separate implementation tickets. Reuse the draft’s working operations; close each remaining permission, account variant, resource selection and sync gap at its source. Implement a fixture case and an authorised provider case for each new capability.

**Acceptance.** Each released account adapter has its own enrol/read/approved-write/inbound-or-sync/revoke/recovery record and accurate capability discovery. An unqualified operation stays unavailable.

### 6. Complete communications, device and voice adapters

Use the remaining seven rows below. Bind the user to the enrolled endpoint/device; validate incoming events and correlate them with durable action IDs. Test actual delivery with consenting endpoints, including a negative case for disabled or unavailable transport.

**Acceptance.** A bridge acknowledgement is distinguishable from device/carrier delivery. Voice jobs return only the authorised owner’s artifact to the allowed destination. Capabilities match the qualified sender, device and account.

### 7. Promote individual adapters and pilot cohorts

Run the package, PostgreSQL, browser and connector matrices against one version. Record provider versions, host clients, runtime revision, limitations and artifact identities. Follow the repository’s 10, 25 and 100 user pilot sequence only as the preceding cohort meets its acceptance conditions.

**Acceptance.** The release manifest distinguishes source, published CLI/MCP/SDK, deployed service and independently qualified connectors. An operator can disable a single adapter without losing queued or uncertain actions.

## Connector delivery matrix for steps 5 and 6

Review these against the [development branch adapter matrix](https://github.com/splitintech/spiderman/blob/4c61c53ae0aee9682312d81b2ad1aa795b28a6bf/docs/adapters.md). Its implementations remain branch evidence until merged. For each row, start with a fresh test identity, exercise only granted resources, retain a redacted upstream receipt and test loss or revocation of access.

| Connector | Work to complete or integrate | Required acceptance evidence |
| --- | --- | --- |
| Gmail / Workspace | Bring over reviewed send-as and MIME/draft changes, durable history polling, watch renewal and read-only Sent reconciliation. Configure the actual Pub/Sub subscription and the applicable Google scopes and app approval. | Enrol a mailbox, read a chosen thread, approve a draft/send to a test recipient, process a notification and renew the watch. Resolve a lost acknowledgement from Sent, then revoke the grant. |
| IMAP / SMTP | Integrate tested folder, flag, draft, UID-validity and Sent lookup changes. Finish token-broker and automatic Sent-copy configuration for supported server families. Qualify IDLE or the declared polling mode. | Demonstrate reconnect after a changed mailbox UID validity, one accepted SMTP message to an authorised recipient and one matching Sent copy. Document exact supported TLS server/authorization combinations. |
| Outlook mail | Integrate reviewed Graph draft/edit/reply/forward, delta, Sent confirmation and renewable subscriptions. Verify allowed aliases and mailbox account types for the requested delegated scopes. | Capture a sandbox message, reply and provider receipt, renew the subscription and resume from an expired delta cursor. Qualify mail separately from any calendar service. |
| Google Drive | Integrate bounded content upload/download/export, conditional updates and watch work. Implement or narrow picker selection and descendant policy. Distinguish provider scopes from app resource permissions. | An explicitly selected file/folder operation succeeds, an unselected sibling is declined, removed permission takes effect and a restarted feed resolves to the correct changes. |
| Google Sheets | Integrate sheet creation, bounded structural batch and export. Complete picker enrollment. Detect concurrent version/range edits or require renewed review when a non-atomic overwrite cannot be guaranteed. | A read, approved write and append use the selected workbook. A simultaneous editor change cannot be silently overwritten, and the exported result matches the agreed cells. |
| Google Calendar | Integrate recurring/time-zone cases and renewable channels. Define the booking identity, change ownership and human conflict policy with the linking host. Implement cursor-expiry resync and duplicate/cancellation handling. | One booking survives bidirectional create, edit, conflicting edit, cancel and restart with one canonical calendar event. Verify all-day and recurring dates across a clock change. |
| WhatsApp Business | Complete media upload and lifecycle around the reviewed message/template and signed inbound/delivery paths. Verify the actual business sender, template and permitted conversation. | A test number receives an approved text/template and media item. Redelivery of a callback updates the existing receipt once and failed delivery stays visible. |
| WhatsApp personal | Pin the supported pairing helper, isolate its encrypted session per owner, implement enrollment, inbound/media, disconnect, revocation and recovery. Keep default registration gated by availability. | A consenting physical device pairs, receives and sends to a test peer, survives restart and loses access after unpairing. No other owner can use its session. |
| iMessage / BlueBubbles | Extend the working relay flow with verified device/owner enrollment, the outbound helper and durable incoming spool/reconciliation. Qualify reviewed attachment/group handling and relay migration. | A real authorised Mac and test recipient confirm history, delivery and attachment receipt. After an offline interval or relay switch, messages reconcile once with the intended owner. |
| Android Messages | Pin and operate the external Matrix/Google Messages bridge. Verify each account, room and device binding. Add missing upstream media/incoming reconciliation and explicit transport evidence. | Use paired test devices to collect separate RCS, SMS and MMS results for each claimed mode, including carrier/device outcome, disconnect and recovery. Preserve which transport actually handled the message. |
| RCS for Business | Obtain a test brand/agent and supported carrier recipient. Implement or complete media, authenticated ingress and delivery-state normalization, then verify recipient capability changes. | Brand-approved test flow supplies a provider and device receipt for text/media. An unavailable recipient is surfaced as unsupported and duplicate callbacks do not double-deliver. |
| Plivo | Reuse reviewed caller ownership, bounded calls and callback handling. Complete the authorised inbound routing, recording/transcription and transfer features that will be advertised. Account for audio, completion and consent separately. | Use a test number for one inbound and one outbound call. Verify the human-approved destination, duration, provider final state, any consented recording/handoff, and recovery from a lost callback. |
| Ozzy | Integrate owner-scoped enrollment, audition, approval, activation and artifact retrieval from the draft. Bind voice/job identity to the initiating channel and reconcile failures before retry. | Two consented test accounts remain isolated while concurrent jobs run. The reviewed owner receives the right artifact in the approved channel after restart, and deletion/revocation takes effect. |

## Verification

- Build the locked source checkout. `npm run build`.
- Run the disposable PostgreSQL path. `npm run test:postgres`.
- Exercise the package installation contract. Run `npm run pack:all`, build the wheel with `python3 -m pip wheel --no-deps ./python --wheel-dir artifacts/python`, and run `npm run test:install`.
- Check operator UI behavior. `npm run test:browser`.
- Launch the built local stdio server for a configured test agent. `node packages/cli/dist/index.js mcp`.

## Implementation record · 1 January 2027

The candidate integrates the ten commits from draft [PR #1](https://github.com/splitintech/spiderman/pull/1) at `4c61c53ae0aee9682312d81b2ad1aa795b28a6bf` and preserves the audited default's walkthrough and plan commits. The lockfile resolves Hono 4.13.28 and cross-spawn 7.1.2. Both starting refs reproduced the dependency failure. The patched `npm audit --audit-level=high` returned zero vulnerabilities.

The tested code revision is [`87df75f449669f1ca9e04cae807019f4408a3719`](https://github.com/splitintech/spiderman/commit/87df75f449669f1ca9e04cae807019f4408a3719). Its local source suite passed 110 cases with zero failures. The PostgreSQL-only case skipped in that run passed in the separate three-case native run, which included SQLite and PostgreSQL service-process restores. Chromium and WebKit passed all 12 cases. The generated booking and iMessage spool methods loaded from the final wheel installed offline into a clean Python environment. These checks used synthetic upstreams and accounts.

Both GitHub workflow runs passed their container, contracts and integration, and browser jobs. The integration jobs built and inspected the 21 npm archives, installed each independently, checked authorization across installed module copies, installed the Python wheel and passed the dependency gate. The container jobs built the image, verified non-root storage initialization and exported it. [Push run](https://github.com/splitintech/spiderman/actions/runs/53227717998) · [Pull request run](https://github.com/splitintech/spiderman/actions/runs/53227721503).

| Artifact from the tested push | GitHub artifact SHA-256 |
| --- | --- |
| [Development packages](https://github.com/splitintech/spiderman/actions/runs/53227717998/artifacts/18435949394) | `e3365f240a5f860fdbfe0de35cb2e94e7063e349e39949332f980574a5864faf` |
| [Development container](https://github.com/splitintech/spiderman/actions/runs/53227717998/artifacts/18436503799) | `33762fc73ca85a3961a568a803a6486baafdd854978befe4893a263bcbfc2ecc` |
| [Browser evidence](https://github.com/splitintech/spiderman/actions/runs/53227717998/artifacts/18435639094) | `9705ada0d39a0aa516fb051048886bee87cac2ead12871ed69c6d7a2a59289fd` |

| Step | Source and local evidence | Release or operator gate |
| --- | --- | --- |
| 1. Reconcile default and draft | Integrated packaging isolation, OAuth/MIME, durable subscriptions and feeds, read-only reconciliation and owned voice artifacts. Both hosted checks passed for the tested candidate and retained their package, container and browser artifacts. | Deployment and provider qualification remain open. |
| 2. Installation | Packed and inspected 21 npm archives. Each installed in a new project. The installed CLI initialized storage and independently launched the API, MCP stdio and worker. A separately installed Python 0.1.0a3 wheel loaded its SDK and license notices. Duplicate package copies preserved authorization and error semantics. | All four public exact-version lookups returned HTTP 404 for npm `@splitin/spiderman-cli`, `@splitin/spiderman-mcp`, `@splitin/spiderman-sdk` at `0.1.0-alpha.3` and PyPI `splitin-spiderman` at `0.1.0a3`. The setup guide uses source or local development artifacts. Publication and clean registry installs remain open. |
| 3. Agent transports | Real MCP SDK clients used the five basic tools over stdio and authenticated HTTP. Two delegated agent subjects remained isolated. An expired delegated token was rejected, a withdrawn resource became inaccessible, and the agent could not approve. A separate worker executed the host-approved payload and the agent recovered the durable receipt after reconnect. | Provision real deployment principals and exercise the intended host's TLS, token issuance and account enrollment. |
| 4. Persistence | Disposable SQLite and native PostgreSQL 17 ran separate worker races and survived API restart, worker termination after simulated upstream acceptance, expired lease, deduplicated retry, isolated backup and restore. The drill used native SQLite backup and PostgreSQL `pg_dump`/`pg_restore` with the matching fixture key. Subscription renewal, duplicate callbacks, expired/revoked credentials and cursor recovery are covered by targeted fixtures. | Repeat the drill for the operator's database, key, workers and authorized upstreams. Ambiguous writes remain held where a provider cannot supply matching reconciliation evidence. |
| 5. Account and document adapters | Integrated the working draft capabilities. Added reviewed IMAP Sent copies, formula-aware Sheets preflight with per-action approval and embedded canonical Calendar booking links and recovery. See each row below. | Every account adapter still needs its own approved enrollment, provider receipt, inbound/sync, revocation and recovery record. |
| 6. Communications, device and voice adapters | Added reviewed WhatsApp and RCS Business media and authenticated callback evidence tied to the original action. Added selected BlueBubbles polling, verified Matrix device and room binding plus opt-in media and polling, and consent-gated Plivo transcription. Integrated owner-bound Ozzy workflow and artifacts. | Carrier delivery, paired devices, production helper deployment and consented live recordings/voice quality remain open. |
| 7. Promotion | A provider can be suspended with `SPIDERMAN_DISABLED_PROVIDERS`. Discovery marks it unavailable, pending actions stay queued and uncertain receipts persist. The package manifest records source identity and archive digests. | The candidate is development alpha. Release, deployment, individually qualified connectors and the 10/25/100 pilot gates remain open. |

### Connector fixtures and remaining work

| Connector | Source and automated evidence | Remaining implementation or live acceptance |
| --- | --- | --- |
| Gmail / Workspace | Verified aliases, UTF-8 MIME, structured reply/forward, drafts, history, signed Pub/Sub ingress, renewable watches and exact Sent reconciliation. Fixtures cover lost acknowledgment and revocation. | Configure the authorized application, approved scopes and Pub/Sub push service. Run a mailbox owner’s send, notification, renewal and revocation drill. |
| IMAP / SMTP | Verified mailbox folder scoping, UID-validity polling, optional reviewed `sentCopyFolder` and trusted custom OAuth renewal. The adapter keeps SMTP acceptance if IMAP storage cannot be confirmed and never retries SMTP to repair a Sent copy. | Qualify the intended token broker, explicitly allowlisted TLS servers, their polling modes and server-specific Sent behavior with authorized test accounts. |
| Outlook mail | Verified delegated identity and scopes, Graph draft/edit/reply/forward, conditional updates, immutable Sent confirmation, delta reset and basic renewable subscriptions. | Qualify permitted aliases, both supported delegated account environments and webhook delivery. Outlook Calendar is outside this mail connector. |
| Google Drive | Integrated bounded upload, download, export, conditional moves and metadata edits, plus a durable authorized feed. Manual owner selection verifies every added ID through Drive. Descendants must be selected individually. | Qualify approval, permission removal and watch recovery in an authorized account. An embedded Picker UI remains outside the documented manual selection flow. |
| Google Sheets | Integrated structure, append, export and provider-verified manual workbook selection. Formula-aware preflight detects underlying formula changes and requires a fresh reviewed proposal after a conflict. | Verify live export and concurrent edits. The API flow retains a race between preflight and write. |
| Google Calendar | Calendar cursor expiry records a gap and bounded recovery snapshot. The ordinary CLI and human-only HTTP routes control a stable provider event using explicit host decisions, expected revisions and ETags. The fixture covers recurrence across a clock change, conflict, adoption, cancel and restart. | Wire the booking host's domain state updates and qualify real subscriptions and the two-way lifecycle in the authorized host environment. |
| WhatsApp Business | Reviewed media upload/download/delete/send, signed text/media ingress and state tied to the original durable action. Fixtures cover early callback, duplicate delivery and sender isolation. | Qualify the approved Meta sender/template, authorized test conversation and media on the actual devices. |
| WhatsApp personal | Pinned Baileys 7.4.0 CLI enrollment, protected owner sessions, explicit peer scopes, reviewed text/image dispatch and durable inbound catch-up. An owner can unpair and withdraw the connection. | Qualify pairing, restart, delivery and unpairing on a consenting physical device. Direct peers are the supported scope. Group and incoming attachment-byte workflows remain open. |
| iMessage / BlueBubbles | Text/history and approved attachment send are scoped to the selected chat. Mac and Messages-account binding checks support same-device relay migration. The owner can import a verified bounded spool by provider GUID. The feed persists inbound IDs and deduplicates after restart. | Qualify actual Mac/device enrollment, relay rotation and recovery with a consenting test account. Verify history, group attachments and device receipts. |
| Android Messages | Verified Matrix user, device and room membership at enrollment and dispatch. Stable Matrix transaction ID, bounded RCS/MMS media, room polling cursor and limited-timeline gap evidence. Bridge acceptance remains separately visible. | Install and pin the actual mautrix deployment. Verify paired phone ownership and independent RCS, SMS and MMS outcomes and recovery. |
| RCS for Business | Agent and recipient capability probes, stable text/media message IDs, authenticated ingress and normalized signed delivery evidence. Fixtures cover verification and redelivery. | Qualify the approved brand and agent with a supported consenting carrier recipient. Verify challenge delivery, media capability changes and actual device receipts. |
| Plivo | Owned caller, bounded calls, signed V3 callbacks, recording and transfer controls. Transcription is reviewed and limited to a selected call and matching recording. Verified inbound numbers can play an opt-in greeting and hand off to an allowlisted HTTPS answer application. | Qualify consented inbound/outbound audio, provider final state and handoff, recording and transcript quality with an authorized account. |
| Ozzy | Durable owned enrollment, audition, activation approval, generation and retrieval. Inbound event identity binds delivery to the enrolled conversation and revision, and recovered evidence can resume a held stage without a duplicate mutation. | Verify live concurrency and revocation with two consented owners, audio quality, the authenticated artifact gateway and delivery to each approved channel. |

## Recovery and handoff

Disable the affected connector first, stop new writes and drain or inspect the existing queue. Preserve the database, matching runtime/package build and vault key separately. Restore one dispatch owner, reconcile uncertain actions with upstream receipts, and only then reopen that connector.

## Source and test references

- [docs/setup.md](https://github.com/splitintech/spiderman/blob/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e/docs/setup.md)
- [docs/adapters.md](https://github.com/splitintech/spiderman/blob/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e/docs/adapters.md)
- [packages/cli/src/index.ts](https://github.com/splitintech/spiderman/blob/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e/packages/cli/src/index.ts)
- [packages/mcp/src/index.ts](https://github.com/splitintech/spiderman/blob/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e/packages/mcp/src/index.ts)
- [packages/server/src/index.ts](https://github.com/splitintech/spiderman/blob/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e/packages/server/src/index.ts)
- [packages/providers/src/index.ts](https://github.com/splitintech/spiderman/blob/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e/packages/providers/src/index.ts)
- [tests/interfaces.test.mjs](https://github.com/splitintech/spiderman/blob/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e/tests/interfaces.test.mjs)
- [docs/releases.md](https://github.com/splitintech/spiderman/blob/5d2d1d404ab1756d80b0cc476b87f3f52ee08e1e/docs/releases.md)
