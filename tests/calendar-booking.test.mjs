import assert from "node:assert/strict";
import { test } from "node:test";
import { Engine } from "@splitin/spiderman-core";
import {
  CalendarBookingLinker,
  GoogleProvider,
} from "@splitin/spiderman-provider-google";
import { SqliteStore } from "@splitin/spiderman-store-sqlite";
import { EncryptedVault } from "@splitin/spiderman-vault";
import { createApp } from "@splitin/spiderman-server";

test("canonical Calendar booking keeps one provider event across review, owner edit conflict, adoption, cancellation and restart", async () => {
  const store = new SqliteStore(":memory:");
  let remote;
  let creates = 0;
  let updates = 0;
  const version = (n) => `"version-${n}"`;
  const p = new GoogleProvider("google-calendar", async (input, init) => {
    const url = new URL(input);
    if (url.pathname === "/tokeninfo")
      return Response.json({
        email: "alice@example.test",
        scope: "https://www.googleapis.com/auth/calendar.events",
      });
    if (init.method === "POST") {
      creates++;
      remote = { ...JSON.parse(init.body), etag: version(1) };
      return Response.json(remote);
    }
    assert.ok(url.pathname.endsWith(`/events/${remote.id}`));
    if (init.method === "GET") return Response.json(remote);
    if (init.headers["If-Match"] !== remote.etag)
      return new Response(null, { status: 412 });
    if (init.method === "DELETE") {
      remote = { ...remote, status: "cancelled" };
      return new Response(null, { status: 204 });
    }
    assert.equal(init.method, "PUT");
    updates++;
    remote = { ...JSON.parse(init.body), id: remote.id, etag: version(3) };
    return Response.json(remote);
  });
  const engine = new Engine(
    store,
    new EncryptedVault(store, Buffer.alloc(32, 10)),
  ).register(p);
  const owner = "alice",
    calendarId = "selected-calendar";
  const forecast = {
    summary: "Fixture booking",
    start: {
      dateTime: "2027-03-14T09:00:00-04:00",
      timeZone: "America/New_York",
    },
    end: {
      dateTime: "2027-03-14T10:00:00-04:00",
      timeZone: "America/New_York",
    },
    recurrence: ["RRULE:FREQ=WEEKLY;COUNT=2"],
  };
  let broker = new CalendarBookingLinker(engine);
  const dispatch = async (action) => {
    await engine.approve(owner, action.id, action.inputDigest);
    return engine.runOnce();
  };
  try {
    const connection = await engine.connect(
      owner,
      "google-calendar",
      { accessToken: "synthetic" },
      [calendarId],
    );
    await assert.rejects(
      broker.bind(owner, "booking:fixture", connection.id, "other"),
      /booking_calendar_not_selected/,
    );
    const link = await broker.bind(
      owner,
      "booking:fixture",
      connection.id,
      calendarId,
    );
    const app = createApp(engine, {
      calendarBookings: broker,
      authenticate: async (token) =>
        token === "fixture-human"
          ? { owner, kind: "human" }
          : { owner, kind: "agent" },
    });
    const bookingPath = `/v1/calendar-bookings/${link.id}`;
    const api = (path, actor, body) =>
      app.request(path, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer fixture-${actor}`,
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    assert.equal((await api(bookingPath, "agent")).status, 403);
    assert.equal(
      (
        await api(bookingPath + "/propose", "agent", {
          expectedRevision: 0,
          event: forecast,
        })
      ).status,
      403,
    );
    assert.equal((await api(bookingPath, "human")).status, 200);
    await assert.rejects(broker.get("bob", link.id), /not_found/);
    await engine.policy(owner, {
      connectionId: connection.id,
      operations: ["calendar.create"],
      resources: [calendarId],
      expiresAt: Date.now() + 60000,
      maxActions: 2,
    });
    const proposed = await api(bookingPath + "/propose", "human", {
      expectedRevision: 0,
      event: forecast,
    });
    assert.equal(proposed.status, 202);
    const create = await proposed.json();
    const publicLink = await (await api(bookingPath, "human")).json();
    assert.deepEqual(publicLink.pending, { actionId: create.id });
    assert.equal(create.state, "awaiting_approval");
    assert.equal(await engine.runOnce(), undefined);
    broker = new CalendarBookingLinker(engine);
    assert.equal(
      (await broker.propose(owner, link.id, 0, { event: forecast })).id,
      create.id,
    );
    assert.equal((await dispatch(create)).state, "succeeded");
    const { link: published } = await broker.settle(owner, link.id);
    assert.equal(published.eventId, remote.id);
    assert.equal(published.revision, 1);
    remote = { ...remote, etag: version(2), summary: "Owner-edited title" };
    const disputed = await broker.propose(owner, link.id, 1, {
      event: { ...forecast, summary: "Host edit" },
    });
    assert.equal((await dispatch(disputed)).error, "provider_http_412");
    await broker.settle(owner, link.id);
    assert.equal(remote.summary, "Owner-edited title");
    const evidence = await broker.inspectRemote(owner, link.id);
    await engine.runOnce();
    const adopted = await broker.acceptRemote(owner, link.id, 1, evidence.id);
    assert.equal(adopted.revision, 2);
    assert.equal(adopted.etag, version(2));
    await assert.rejects(
      broker.acceptRemote(owner, link.id, 2, evidence.id),
      /booking_evidence_invalid/,
    );
    const update = await broker.propose(owner, link.id, 2, {
      event: { ...forecast, summary: "Reviewed title" },
    });
    assert.equal((await dispatch(update)).state, "succeeded");
    assert.equal((await broker.settle(owner, link.id)).link.revision, 3);
    const cancel = await broker.propose(owner, link.id, 3, { cancel: true });
    assert.equal((await dispatch(cancel)).state, "succeeded");
    assert.equal((await broker.settle(owner, link.id)).link.cancelled, true);
    assert.equal(remote.status, "cancelled");
    assert.equal(creates, 1);
    assert.equal(updates, 1);
    await engine.deleteData(owner);
    await assert.rejects(broker.get(owner, link.id), /not_found/);
  } finally {
    await store.close();
  }
});
