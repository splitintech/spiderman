# spiderman functional readiness audit

30 December 2026 · Reviewed `main` at [51723c8cd6](https://github.com/splitintech/spiderman/commit/51723c8cd6282fdcfb023b7956d7cdf862ab8280).

**Development alpha. Agent and connector workflow verified with a simulated upstream. Live connector acceptance remains open.**

A trusted host supplies the principal. The CLI, MCP and TypeScript/Python clients reach a shared action engine. A local or self-hosted API and a separately running worker share durable state. SQLite and PostgreSQL are supported.

## User workflows and backend coverage

| Workflow | Evidence at this revision | Remaining boundary |
| --- | --- | --- |
| Install and enrol | A Node 24 source build started the CLI. Using synthetic credentials, a human operator initialized the local database, started the API and enrolled a loopback BlueBubbles server through the CLI. | Provider grants, device pairing and human approval belong to the host or operator. A public checkout supplies none of those credentials. |
| Connect an agent | A real MCP SDK client connected over stdio and listed `connections`, `capabilities`, `propose_action`, `action_status` and `action_result`. The authenticated HTTP MCP endpoint returned the completed result. | Configure the stdio launch command or an authenticated remote MCP URL in the agent. The host must bind each request to the correct principal. |
| Read and write | The worker read message history. A synthetic send waited for separate human approval, then ran once and returned a receipt. Disconnect completed. The upstream server recorded the intended history and send requests. | This qualifies the interfaces and queue on loopback. It leaves carrier delivery, account ownership, live webhooks and third-party policy approval open. |
| Storage and restart | The integration, core, OAuth, lifecycle and provider tests ran against fixtures. A separate test used a disposable PostgreSQL server. | A production operator still needs a restore drill, worker restart/reconciliation and multi-user isolation evidence for their installation. |

## Connector-by-connector findings

| Connector | Implemented path | Open acceptance or implementation |
| --- | --- | --- |
| Gmail / Workspace | OAuth, mail search, thread and attachment reads, draft/send and mailbox changes | Renew incoming watches, reconcile sends and qualify aliases/replies and restricted scopes. |
| IMAP / SMTP | Allowlisted TLS endpoint, read/search and send with a message ID | OAuth where required, folder/draft operations, incoming changes and sent-folder reconciliation. |
| Outlook mail | Graph account, messages, attachments, draft/send/reply, move and delta | Qualify subscriptions, recovery, aliases and additional draft/forward operations. |
| Google Drive | Read/search, create, conditional metadata updates, trash/share and changes | Content upload/download, picker, move, selected descendants and cursor recovery. |
| Google Sheets | Workbook/range read, creation and value/formula update or append | Bounded batches, sheet creation, export, concurrent edits and picker. |
| Google Calendar | Event reads, free/busy, create and conditional update/delete | Subscription renewal, recurrence, sync-token recovery and two-way host synchronization. |
| WhatsApp Business | Configured Meta number and text/template submission | Real sender/template approval, media and signed inbound/delivery callbacks. |
| WhatsApp personal | Injectable paired-session interface | Pairing helper and device/session recovery. The default CLI does not register this adapter. |
| iMessage / BlueBubbles | Loopback enrolment, history and approved text send passed in this audit | Real Mac ownership, attachments, inbound durability and delivery on a paired device. |
| Android Messages | Matrix account, room history and idempotent send with explicit transport binding | Deploy and pair the external bridge. Verify device, room, carrier and receipt for each transport. |
| RCS for Business | Agent/recipient capability lookup and text request with stable message ID | Brand approval, carrier devices, media and signed delivery events. |
| Plivo | Account check, reviewed outbound call, lookup and hangup | Qualify caller ID, callbacks, inbound routing, artifact handling and call outcomes. |
| Ozzy | Voice discovery, enrollment, audition, activation and generation jobs | Persist and retrieve the artifact, deliver it to the originating channel and assess quality with consent. |

The repository marks the adapters as automated-only. Connector visibility depends on operator configuration and granted scopes. An agent can discover, propose and inspect actions. A human or trusted policy controls enrolment and approval.

For local stdio, build the workspace and configure the agent to launch `node packages/cli/dist/index.js mcp`. For a remote client, supply the authenticated `/v1/mcp` endpoint. The runtime also needs the action worker and the correct database/profile. See the setup and adapter sources below.

## Verification record

| Check | Entry point | Observed result |
| --- | --- | --- |
| build | `npm run build` | Passed |
| cli-help | `node packages/cli/dist/index.js --help` | Passed |
| integration | `node --test tests/core.test.mjs tests/interfaces.test.mjs tests/providers.test.mjs tests/oauth.test.mjs …` | Passed · 32 pass, 0 fail, 0 skipped |
| postgres | `node scripts/test-postgres.mjs` | Passed · 1 pass, 0 fail, 0 skipped |
| CLI, MCP and worker | Local CLI + MCP SDK + simulated BlueBubbles | Passed · read, held write, human approval, worker execution, HTTP MCP receipt and disconnect |

GitHub reported **failure** on the reviewed commit.

- [container](https://github.com/splitintech/spiderman/actions/runs/51586053887/job/159439612628) — success.
- [contracts-and-integration](https://github.com/splitintech/spiderman/actions/runs/51586053887/job/159439613111) — failure.
- [browsers](https://github.com/splitintech/spiderman/actions/runs/51586053887/job/159439613090) — success.

The contracts-and-integration job reached its dependency audit and failed that gate. The green local protocol and database checks coexist with a red default-branch release check.

## Distribution and hosted evidence

GitHub listed no published release for this repository at the time of review. The source revision is identified above.

| Exact package checked | Registry response |
| --- | --- |
| [@splitin/spiderman-cli@0.1.0-alpha.1](https://registry.npmjs.org/@splitin%2Fspiderman-cli/0.1.0-alpha.1) | HTTP 404 · version unavailable from the public registry |
| [@splitin/spiderman-mcp@0.1.0-alpha.1](https://registry.npmjs.org/@splitin%2Fspiderman-mcp/0.1.0-alpha.1) | HTTP 404 · version unavailable from the public registry |
| [@splitin/spiderman-sdk@0.1.0-alpha.1](https://registry.npmjs.org/@splitin%2Fspiderman-sdk/0.1.0-alpha.1) | HTTP 404 · version unavailable from the public registry |
| [splitin-spiderman@0.1.0a1](https://pypi.org/pypi/splitin-spiderman/0.1.0a1/json) | HTTP 404 · version unavailable from the public registry |

The [public engineering page](https://www.splitin.net/engineering/open-internal-tools/spiderman) returned HTTP 200 with Vercel’s `react-request-ssr` response header and a heading in the original HTML. This checks the product page. The workflow results above describe the executable itself.

## Implemented on an open development branch

[Draft PR #1](https://github.com/splitintech/spiderman/pull/1) at [4c61c53ae0](https://github.com/splitintech/spiderman/commit/4c61c53ae0aee9682312d81b2ad1aa795b28a6bf) changes the CLI and package manifests and adds dedicated subscription, sync, reconciliation and voice workflow code. Its adapter matrix describes durable Gmail watch renewal, richer MIME operations and owner-scoped voice artifact delivery. Its release checklist includes independent package installs. GitHub reported successful integration, browser and container checks on that branch.

These changes had not merged at the audit cutoff. A clean install test using locally packed artifacts does not publish a version to npm or PyPI. Branch documentation still lists live account, device, callback and voice acceptance work. [Branch adapter matrix](https://github.com/splitintech/spiderman/blob/4c61c53ae0aee9682312d81b2ad1aa795b28a6bf/docs/adapters.md) · [Branch release requirements](https://github.com/splitintech/spiderman/blob/4c61c53ae0aee9682312d81b2ad1aa795b28a6bf/docs/releases.md).

## Acceptance still open

Resolve the default-branch CI failure, qualify one provider with an authorised account across enrolment, read, reviewed write, disconnect and recovery, then repeat for each advertised adapter before promoting it.

## Reviewed source

- [docs/setup.md](https://github.com/splitintech/spiderman/blob/51723c8cd6282fdcfb023b7956d7cdf862ab8280/docs/setup.md)
- [docs/adapters.md](https://github.com/splitintech/spiderman/blob/51723c8cd6282fdcfb023b7956d7cdf862ab8280/docs/adapters.md)
- [packages/cli/src/index.ts](https://github.com/splitintech/spiderman/blob/51723c8cd6282fdcfb023b7956d7cdf862ab8280/packages/cli/src/index.ts)
- [packages/mcp/src/index.ts](https://github.com/splitintech/spiderman/blob/51723c8cd6282fdcfb023b7956d7cdf862ab8280/packages/mcp/src/index.ts)
- [packages/server/src/index.ts](https://github.com/splitintech/spiderman/blob/51723c8cd6282fdcfb023b7956d7cdf862ab8280/packages/server/src/index.ts)
- [packages/providers/src/index.ts](https://github.com/splitintech/spiderman/blob/51723c8cd6282fdcfb023b7956d7cdf862ab8280/packages/providers/src/index.ts)
- [tests/interfaces.test.mjs](https://github.com/splitintech/spiderman/blob/51723c8cd6282fdcfb023b7956d7cdf862ab8280/tests/interfaces.test.mjs)
- [docs/releases.md](https://github.com/splitintech/spiderman/blob/51723c8cd6282fdcfb023b7956d7cdf862ab8280/docs/releases.md)
