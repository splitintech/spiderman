import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SignJWT } from "jose";
import { PostgresStore } from "@splitin/spiderman-store-postgres";
import { SqliteStore } from "@splitin/spiderman-store-sqlite";

const cli = resolve(
  process.env.SPIDERMAN_INSTALL_TEST_CLI ?? "packages/cli/dist/index.js",
);
const requiredTools = [
  "connections",
  "capabilities",
  "propose_action",
  "action_status",
  "action_result",
];
const chat = "iMessage;-;pilot-fixture";
const otherChat = "iMessage;-;unselected-fixture";
const delegationSecret = "spiderman-runtime-fixture-secret-at-least-32-bytes";

async function token(owner, kind, age = 0) {
  const issuedAt = Math.floor(Date.now() / 1000) - age;
  return new SignJWT({ actor_kind: kind })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(owner)
    .setIssuer("splitin")
    .setAudience("spiderman")
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 110)
    .sign(new TextEncoder().encode(delegationSecret));
}

function call(client, name, args = {}) {
  return client.callTool({ name, arguments: args });
}

async function readTool(client, name, args) {
  const response = await call(client, name, args);
  assert.ok(!response.isError, response.content[0]?.text);
  return JSON.parse(response.content[0].text);
}

for (const databaseUrl of [
  null,
  process.env.SPIDERMAN_TEST_DATABASE_URL,
].filter((value) => value !== undefined)) {
  test(
    `installed runtime protocol and restart run on ${databaseUrl ? "PostgreSQL" : "SQLite"}`,
    { timeout: 180000 },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "spiderman-process-"));
      const db = join(dir, "runtime.sqlite");
      t.after(() => rm(dir, { recursive: true, force: true }));
      const sent = [];
      const reads = [];
      const lostReply = "Accepted upstream but response never returned";
      const upstreamAcceptance = Promise.withResolvers();
      const bridge = createServer(async (req, res) => {
        const url = new URL(req.url, "http://fixture.test");
        res.setHeader("Content-Type", "application/json");
        if (url.searchParams.get("password") !== "local-fixture-password") {
          res.writeHead(401).end("{}");
          return;
        }
        if (url.pathname === "/api/v1/server/info") {
          res.end(
            JSON.stringify({
              data: { os_version: "fixture", server_version: "1.9.12" },
            }),
          );
          return;
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const input = JSON.parse(Buffer.concat(chunks));
        if (url.pathname === "/api/v1/message/query") {
          reads.push(input);
          res.end(
            JSON.stringify({
              data: [{ guid: "fixture-history-1", text: "Previous message" }],
            }),
          );
        } else if (url.pathname === "/api/v1/message/text") {
          sent.push(input);
          if (input.message === lostReply) {
            upstreamAcceptance.resolve(input.tempGuid);
            return;
          }
          res.end(JSON.stringify({ data: { guid: "fixture-accepted-1" } }));
        } else res.writeHead(404).end("{}");
      });
      bridge.listen(0, "127.0.0.1");
      await once(bridge, "listening");
      const origin = `http://127.0.0.1:${bridge.address().port}`;
      t.after(() => new Promise((done) => bridge.close(done)));
      const env = {
        PATH: process.env.PATH,
        SPIDERMAN_BRIDGE_ORIGINS: origin,
        SPIDERMAN_DB: db,
        SPIDERMAN_MASTER_KEY: "ab".repeat(32),
        SPIDERMAN_TOKEN: "spiderman-runtime-fixture-token-at-least-32-bytes",
        SPIDERMAN_OWNER: "runtime-fixture-alice",
        SPIDERMAN_DELEGATION_SECRET: delegationSecret,
        ...(databaseUrl ? { SPIDERMAN_DATABASE_URL: databaseUrl } : {}),
      };
      const start = (args, overrides = {}, input) => {
        const child = spawn(process.execPath, [cli, ...args], {
          cwd: dir,
          env: { ...env, ...overrides },
          stdio: "pipe",
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (data) => {
          stdout += data;
        });
        child.stderr.setEncoding("utf8").on("data", (data) => {
          stderr += data;
        });
        child.stdin.end(
          input === undefined ? undefined : JSON.stringify(input),
        );
        const exit = once(child, "close");
        t.after(async () => {
          if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGTERM");
          await exit;
        });
        return { child, exit, stdout: () => stdout, stderr: () => stderr };
      };
      const run = async (args, options, input) => {
        const p = start(args, options, input);
        assert.equal((await p.exit)[0], 0, p.stderr());
        return JSON.parse(p.stdout());
      };
      async function listen(overrides) {
        const p = start(["serve", "--port", "0"], overrides);
        const port = await new Promise((accept, reject) => {
          p.child.stderr.on("data", () => {
            const match = /Spiderman listening on 127\.0\.0\.1:(\d+)/.exec(
              p.stderr(),
            );
            if (match) accept(match[1]);
          });
          p.exit.then(() =>
            reject(new Error(p.stderr() || "API exited before listening")),
          );
        });
        return { ...p, url: `http://127.0.0.1:${port}` };
      }
      const remote = async (server, owner) => {
        const client = new Client({
          name: "runtime-http-fixture",
          version: "1",
        });
        t.after(() => client.close());
        await client.connect(
          new StreamableHTTPClientTransport(new URL(`${server.url}/v1/mcp`), {
            fetch: async (url, init) => {
              const headers = new Headers(init?.headers);
              headers.set(
                "Authorization",
                `Bearer ${await token(owner, "agent")}`,
              );
              return fetch(url, { ...init, headers });
            },
          }),
        );
        return client;
      };
      const control = async (server) => ({
        SPIDERMAN_URL: server.url,
        SPIDERMAN_TOKEN: await token(env.SPIDERMAN_OWNER, "human"),
      });
      assert.equal((await run(["init"])).initialized, true);
      assert.deepEqual(
        await run(["whatsapp-personal", "list"], {
          SPIDERMAN_WHATSAPP_PERSONAL: "true",
        }),
        [],
      );
      const server = await listen();
      const connection = await run(["connect"], await control(server), {
        provider: "imessage",
        credentials: { endpoint: origin, password: "local-fixture-password" },
        resources: [chat],
      });
      assert.equal(connection.credentialRef, "[protected]");
      const local = new Client({ name: "runtime-stdio-fixture", version: "1" });
      const stdio = new StdioClientTransport({
        command: process.execPath,
        args: [cli, "mcp"],
        env,
        cwd: dir,
        stderr: "pipe",
      });
      t.after(() => local.close());
      await local.connect(stdio);
      const http = await remote(server, env.SPIDERMAN_OWNER);
      const bob = await remote(server, "runtime-fixture-bob");
      for (const client of [local, http]) {
        const names = (await client.listTools()).tools.map(({ name }) => name);
        assert.ok(requiredTools.every((name) => names.includes(name)));
        assert.ok(!names.includes("approve"));
        assert.deepEqual(
          (await readTool(client, "connections")).map(({ id }) => id),
          [connection.id],
        );
        assert.equal(
          (
            await readTool(client, "capabilities", {
              connectionId: connection.id,
            })
          ).qualification,
          "automated_only",
        );
      }
      assert.deepEqual(await readTool(bob, "connections"), []);
      assert.equal(
        (await call(bob, "capabilities", { connectionId: connection.id }))
          .isError,
        true,
      );
      const expired = await token(env.SPIDERMAN_OWNER, "agent", 125);
      const authResponse = await fetch(`${server.url}/v1/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${expired}` },
      });
      assert.equal(authResponse.status, 401);

      const propose = (client, operation, input, key) =>
        readTool(client, "propose_action", {
          connectionId: connection.id,
          operation,
          input,
          idempotencyKey: key,
        });
      const read = await propose(
        local,
        "message.history",
        { chatGuid: chat },
        "process-fixture-read",
      );
      assert.equal(read.state, "queued");
      assert.equal((await run(["worker", "--once"])).id, read.id);
      assert.equal(
        (await readTool(http, "action_result", { actionId: read.id })).data[0]
          .guid,
        "fixture-history-1",
      );
      assert.equal(reads.length, 1);

      const writeArgs = { recipient: chat, text: "Approved test fixture" };
      const write = await propose(
        http,
        "message.send",
        writeArgs,
        "process-fixture-write",
      );
      assert.equal(write.state, "awaiting_approval");
      assert.equal(
        (await readTool(local, "action_status", { actionId: write.id })).state,
        "awaiting_approval",
      );
      const approveUrl = `${server.url}/v1/actions/${write.id}/approve`;
      const denied = await fetch(approveUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await token(env.SPIDERMAN_OWNER, "agent")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ digest: write.inputDigest }),
      });
      assert.equal(denied.status, 403);
      assert.deepEqual(await run(["worker", "--once"]), { idle: true });
      assert.deepEqual(sent, []);
      assert.equal(
        (
          await run(
            ["approve", write.id, "--digest", write.inputDigest],
            await control(server),
          )
        ).state,
        "queued",
      );
      assert.deepEqual(
        await run(["worker", "--once"], {
          SPIDERMAN_DISABLED_PROVIDERS: "imessage",
        }),
        { idle: true },
      );
      assert.equal(
        (await readTool(local, "action_status", { actionId: write.id })).state,
        "queued",
      );
      const workerResults = await Promise.all([
        run(["worker", "--once"]),
        run(["worker", "--once"]),
      ]);
      assert.equal(workerResults.filter(({ id }) => id === write.id).length, 1);
      assert.deepEqual(
        sent.map(({ tempGuid, chatGuid, message }) => ({
          tempGuid,
          chatGuid,
          message,
        })),
        [{ tempGuid: write.id, chatGuid: chat, message: writeArgs.text }],
      );
      assert.equal(
        (await call(bob, "action_result", { actionId: write.id })).isError,
        true,
      );
      const interrupted = await propose(
        http,
        "message.send",
        { recipient: chat, text: lostReply },
        "process-fixture-interrupted",
      );
      await run(
        ["approve", interrupted.id, "--digest", interrupted.inputDigest],
        await control(server),
      );
      const interruptedWorker = start(["worker", "--once"]);
      assert.equal(
        await Promise.race([
          upstreamAcceptance.promise,
          interruptedWorker.exit.then(() => undefined),
        ]),
        interrupted.id,
        interruptedWorker.stderr(),
      );
      interruptedWorker.child.kill("SIGKILL");
      await interruptedWorker.exit;
      const leaseStore = databaseUrl
        ? new PostgresStore(databaseUrl)
        : new SqliteStore(db);
      try {
        await leaseStore.transaction(async (tx) => {
          const lease = await tx.get("action", interrupted.id);
          assert.equal(lease.state, "running");
          // Exercise ordinary expired-lease recovery without a two-minute sleep.
          await tx.put("action", lease.id, lease.owner, {
            ...lease,
            leaseUntil: 0,
          });
        });
      } finally {
        await leaseStore.close();
      }
      assert.deepEqual(await run(["worker", "--once"]), { idle: true });
      const uncertain = await readTool(http, "action_status", {
        actionId: interrupted.id,
      });
      assert.equal(uncertain.state, "unknown_outcome");
      assert.equal(uncertain.error, "worker_lease_expired");
      const replay = await propose(
        http,
        "message.send",
        { recipient: chat, text: lostReply },
        "process-fixture-interrupted",
      );
      assert.equal(replay.id, interrupted.id);
      assert.equal(replay.state, "unknown_outcome");
      assert.equal(
        sent.filter(({ tempGuid }) => tempGuid === interrupted.id).length,
        1,
      );
      await local.close();
      await http.close();
      await bob.close();
      server.child.kill("SIGTERM");
      await server.exit;

      const restarted = await listen({
        SPIDERMAN_DISABLED_PROVIDERS: "imessage",
      });
      const reconnected = await remote(restarted, env.SPIDERMAN_OWNER);
      const heldCapabilities = await readTool(reconnected, "capabilities", {
        connectionId: connection.id,
      });
      assert.equal(heldCapabilities.status, "unavailable");
      assert.deepEqual(heldCapabilities.operations, []);
      assert.equal(
        (await readTool(reconnected, "action_status", { actionId: write.id }))
          .providerId,
        "fixture-accepted-1",
      );
      assert.equal(
        (await readTool(reconnected, "action_result", { actionId: write.id }))
          .data.guid,
        "fixture-accepted-1",
      );
      assert.equal(
        (
          await readTool(reconnected, "action_status", {
            actionId: interrupted.id,
          })
        ).state,
        "unknown_outcome",
      );
      await reconnected.close();
      restarted.child.kill("SIGTERM");
      await restarted.exit;

      const active = await listen();
      const activeClient = await remote(active, env.SPIDERMAN_OWNER);
      await run(["resources", connection.id], await control(active), {
        resources: [otherChat],
      });
      const removedScope = await call(activeClient, "propose_action", {
        connectionId: connection.id,
        operation: "message.send",
        input: writeArgs,
        idempotencyKey: "process-fixture-declined",
      });
      assert.equal(removedScope.isError, true);
      assert.match(removedScope.content[0].text, /resource_denied/);
      await activeClient.close();
      active.child.kill("SIGTERM");
      await active.exit;

      if (!databaseUrl) {
        const snapshot = join(dir, "restored.sqlite");
        const source = new DatabaseSync(db, { readOnly: true });
        try {
          await backup(source, snapshot);
        } finally {
          source.close();
        }
        const restoredApi = await listen({ SPIDERMAN_DB: snapshot });
        const restored = await remote(restoredApi, env.SPIDERMAN_OWNER);
        assert.equal(
          (await readTool(restored, "action_result", { actionId: write.id }))
            .data.guid,
          "fixture-accepted-1",
        );
        assert.equal(
          (await readTool(restored, "action_status", { actionId: write.id }))
            .id,
          write.id,
        );
        await restored.close();
      } else {
        const restoreUrl = process.env.SPIDERMAN_TEST_DATABASE_RESTORE_URL;
        if (restoreUrl) {
          const snapshot = join(dir, "snapshot.dump");
          execFileSync(join(process.env.PG_BINDIR, "pg_dump"), [
            "--format=custom",
            "--file",
            snapshot,
            "--dbname",
            databaseUrl,
          ]);
          execFileSync(join(process.env.PG_BINDIR, "pg_restore"), [
            "--exit-on-error",
            "--dbname",
            restoreUrl,
            snapshot,
          ]);
          const restoredApi = await listen({
            SPIDERMAN_DATABASE_URL: restoreUrl,
          });
          const restored = await remote(restoredApi, env.SPIDERMAN_OWNER);
          assert.equal(
            (await readTool(restored, "action_result", { actionId: write.id }))
              .data.guid,
            "fixture-accepted-1",
          );
          assert.equal(
            (await readTool(restored, "action_status", { actionId: write.id }))
              .id,
            write.id,
          );
          await restored.close();
        }
        const cleanupApi = await listen();
        await run(["delete", "--confirm"], await control(cleanupApi));
      }
    },
  );
}
