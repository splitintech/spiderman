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
- Exercise the package installation contract. `npm run test:install`.
- Check operator UI behavior. `npm run test:browser`.
- Launch the built local stdio server for a configured test agent. `node packages/cli/dist/index.js mcp`.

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
