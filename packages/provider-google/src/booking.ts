import { randomUUID } from "node:crypto";
import {
  ConnectorError,
  type ActionRequest,
} from "@splitin/spiderman-contracts";
import { digest, owned, type Engine } from "@splitin/spiderman-core";

const kind = "calendar-booking-link";
type Change = { event: Record<string, unknown> } | { cancel: true };
export interface CalendarBookingLink {
  id: string;
  owner: string;
  connectionId: string;
  calendarId: string;
  eventId?: string;
  etag?: string;
  cancelled: boolean;
  revision: number;
  pending?: { key: string; digest: string; actionId?: string };
}

/** Embedded by a trusted booking host. Enrollment, approval and conflict decisions stay under host control. */
export class CalendarBookingLinker {
  constructor(readonly engine: Engine) {}

  async bind(
    owner: string,
    hostBookingKey: string,
    connectionId: string,
    calendarId: string,
  ) {
    if (
      !hostBookingKey ||
      hostBookingKey.length > 300 ||
      hostBookingKey !== hostBookingKey.trim()
    )
      throw new ConnectorError("booking_identity_invalid");
    const connection = await this.engine.connection(owner, connectionId);
    if (
      connection.status !== "ready" ||
      connection.provider !== "google-calendar" ||
      calendarId === "*" ||
      !connection.resources.includes(calendarId)
    )
      throw new ConnectorError("booking_calendar_not_selected");
    const id = digest({ owner, hostBookingKey });
    return this.engine.store.transaction(async (tx) => {
      const link = await tx.get<CalendarBookingLink>(kind, id);
      if (link) {
        if (
          link.connectionId !== connectionId ||
          link.calendarId !== calendarId
        )
          throw new ConnectorError("booking_binding_immutable");
        return link;
      }
      const created: CalendarBookingLink = {
        id,
        owner,
        connectionId,
        calendarId,
        cancelled: false,
        revision: 0,
      };
      await tx.put(kind, id, owner, created);
      return created;
    });
  }

  async propose(
    owner: string,
    id: string,
    expectedRevision: number,
    change: Change,
  ) {
    const link = await this.get(owner, id);
    if (link.revision !== expectedRevision || link.cancelled)
      throw new ConnectorError("booking_revision_conflict");
    const request = this.request(link, change);
    const connection = await this.engine.connection(owner, link.connectionId);
    if (!connection.resources.includes(link.calendarId))
      throw new ConnectorError("booking_calendar_not_selected");
    this.engine.authorize(connection, request.operation, request.input);
    const fingerprint = digest(request);
    const pending = await this.engine.store.transaction(async (tx) => {
      const current = owned(await tx.get<CalendarBookingLink>(kind, id), owner);
      if (current.revision !== expectedRevision || current.etag !== link.etag)
        throw new ConnectorError("booking_revision_conflict");
      if (current.pending && current.pending.digest !== fingerprint)
        throw new ConnectorError("booking_change_pending");
      const pending = current.pending ?? {
        key: "calendar-booking:" + randomUUID(),
        digest: fingerprint,
      };
      current.pending = pending;
      await tx.put(kind, id, owner, current);
      return pending;
    });
    // The saved key recovers a crash between submitting the broker action and recording its ID.
    const action = await this.engine.submit(
      owner,
      { ...request, idempotencyKey: pending.key },
      { requireHumanApproval: true, connectionRevision: connection.revision },
    );
    await this.engine.store.transaction(async (tx) => {
      const current = owned(await tx.get<CalendarBookingLink>(kind, id), owner);
      if (current.pending?.key !== pending.key)
        throw new ConnectorError("booking_change_replaced");
      current.pending.actionId = action.id;
      await tx.put(kind, id, owner, current);
    });
    return action;
  }

  async settle(owner: string, id: string) {
    const link = await this.get(owner, id);
    if (!link.pending?.actionId) return { link };
    const action = await this.engine.action(owner, link.pending.actionId);
    if (!["succeeded", "failed", "cancelled"].includes(action.state))
      return { link, action };
    const changed = action.state === "succeeded";
    const cancelled = changed && action.operation === "calendar.delete";
    let event: ReturnType<CalendarBookingLinker["eventIdentity"]> | undefined;
    if (changed && !cancelled) {
      const result = (await this.engine.result(owner, action.id)) as {
        extendedProperties?: { private?: { spidermanBooking?: string } };
      };
      event = this.eventIdentity(
        result,
        link.eventId ?? action.id.slice(0, 32),
      );
      if (result.extendedProperties?.private?.spidermanBooking !== link.id)
        throw new ConnectorError("booking_event_identity_unverified");
    }
    return this.engine.store.transaction(async (tx) => {
      const current = owned(await tx.get<CalendarBookingLink>(kind, id), owner);
      if (current.pending?.actionId !== action.id)
        return { link: current, action };
      delete current.pending;
      if (changed) current.revision++;
      if (event) Object.assign(current, event);
      if (cancelled) current.cancelled = true;
      await tx.put(kind, id, owner, current);
      return { link: current, action };
    });
  }

  async inspectRemote(owner: string, id: string) {
    const link = await this.get(owner, id);
    if (!link.eventId || link.cancelled)
      throw new ConnectorError("booking_event_unavailable");
    const connection = await this.engine.connection(owner, link.connectionId);
    if (!connection.resources.includes(link.calendarId))
      throw new ConnectorError("booking_calendar_not_selected");
    return this.engine.submit(
      owner,
      {
        connectionId: link.connectionId,
        operation: "calendar.get",
        input: { calendarId: link.calendarId, eventId: link.eventId },
        idempotencyKey: this.readPrefix(link) + randomUUID(),
      },
      { connectionRevision: connection.revision },
    );
  }

  /** The host calls this after presenting a reviewed provider read to a human. */
  async acceptRemote(
    owner: string,
    id: string,
    expectedRevision: number,
    evidenceActionId: string,
  ) {
    const link = await this.get(owner, id);
    const { action, input } = await this.engine.preview(
      owner,
      evidenceActionId,
    );
    const connection = await this.engine.connection(owner, link.connectionId);
    if (!connection.resources.includes(link.calendarId))
      throw new ConnectorError("booking_calendar_not_selected");
    if (
      action.connectionId !== link.connectionId ||
      action.operation !== "calendar.get" ||
      action.connectionRevision !== connection.revision ||
      !action.idempotencyKey.startsWith(this.readPrefix(link)) ||
      input.calendarId !== link.calendarId ||
      input.eventId !== link.eventId ||
      action.state !== "succeeded"
    )
      throw new ConnectorError("booking_evidence_invalid");
    const remote = (await this.engine.result(owner, action.id)) as {
      status?: string;
    };
    const event = this.eventIdentity(remote, link.eventId);
    return this.engine.store.transaction(async (tx) => {
      const current = owned(await tx.get<CalendarBookingLink>(kind, id), owner);
      if (
        current.pending ||
        current.cancelled ||
        current.revision !== expectedRevision ||
        current.etag !== link.etag
      )
        throw new ConnectorError("booking_revision_conflict");
      if (event.etag === current.etag) return current;
      current.etag = event.etag;
      current.cancelled = remote.status === "cancelled";
      current.revision++;
      await tx.put(kind, id, owner, current);
      return current;
    });
  }

  get(owner: string, id: string) {
    return this.engine.store.transaction(async (tx) =>
      owned(await tx.get<CalendarBookingLink>(kind, id), owner),
    );
  }

  private readPrefix(link: CalendarBookingLink) {
    return `booking-read:${link.id.slice(0, 32)}:${link.revision}:`;
  }

  private eventIdentity(value: unknown, expectedId: string | undefined) {
    const event = value as { id?: unknown; etag?: unknown } | undefined;
    if (
      !event ||
      typeof event.id !== "string" ||
      !event.id ||
      typeof event.etag !== "string" ||
      !event.etag ||
      event.id !== expectedId
    )
      throw new ConnectorError("booking_event_identity_unverified");
    return { eventId: event.id, etag: event.etag };
  }

  private request(
    link: CalendarBookingLink,
    change: Change,
  ): Omit<ActionRequest, "idempotencyKey"> {
    const { connectionId, calendarId, eventId, etag } = link;
    if ("cancel" in change) {
      if (!eventId || !etag)
        throw new ConnectorError("booking_event_unavailable");
      return {
        connectionId,
        operation: "calendar.delete",
        input: { calendarId, eventId, etag },
      };
    }
    const event = {
      ...change.event,
      extendedProperties: { private: { spidermanBooking: link.id } },
    };
    if (!eventId)
      return {
        connectionId,
        operation: "calendar.create",
        input: { calendarId, event },
      };
    if (!etag) throw new ConnectorError("booking_event_identity_unverified");
    return {
      connectionId,
      operation: "calendar.update",
      input: { calendarId, eventId, etag, event },
    };
  }
}
