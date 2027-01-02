import { bindingOf } from "./occurrence.js";
import type { SyncSource, SourceCursor } from "@splitin/spiderman-core";
import { ConnectorError } from "@splitin/spiderman-contracts";
const object = (value: unknown): Record<string, any> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ConnectorError("sync_response_invalid");
  return value as Record<string, any>;
};
const required = (value: unknown): string => {
  if (typeof value !== "string" || !value)
    throw new ConnectorError("sync_cursor_missing");
  return value;
};
function selectedCalendarEvent(resource: string) {
  let ids: unknown;
  try {
    ids = JSON.parse(resource);
  } catch {
    throw new ConnectorError("calendar_event_reference_invalid");
  }
  if (!Array.isArray(ids) || ids.length !== 2 ||
      ids.some((id) => typeof id !== "string" || !id.trim() || id.length > 300) ||
      JSON.stringify(ids) !== resource)
    throw new ConnectorError("calendar_event_reference_invalid");
  return { calendarId: ids[0] as string, eventId: ids[1] as string };
}

export function googleSyncSources(): SyncSource[] {
  return [
    {
      name: "gmail.incoming",
      provider: "gmail",
      expiredCursorErrors: ["provider_http_404"],
      request(_resource, cursor) {
        return cursor?.historyId
          ? {
              operation: "mail.history",
              input: {
                startHistoryId: cursor.historyId,
                ...(cursor.pageToken ? { pageToken: cursor.pageToken } : {}),
                pageSize: 100,
              },
            }
          : { operation: "mail.profile", input: {} };
      },
      parse(raw, _resource, cursor) {
        const data = object(raw);
        if (!cursor?.historyId)
          return {
            cursor: { historyId: required(data.historyId) },
            events: [],
          };
        if (data.history !== undefined && !Array.isArray(data.history))
          throw new ConnectorError("sync_response_invalid");
        const events = (data.history ?? []).flatMap((history: any) =>
          (history.messagesAdded ?? [])
            .filter(
              (entry: any) =>
                !entry.message?.labelIds?.some((label: string) =>
                  ["SENT", "DRAFT"].includes(label),
                ),
            )
            .map((entry: any) => ({
              sourceId: "gmail.message:" + required(entry.message?.id),
              type: "mail.message_received",
              content: {
                messageId: entry.message.id,
                threadId: entry.message.threadId,
                historyId: history.id,
              },
            })),
        );
        const next: SourceCursor = data.nextPageToken
          ? {
              historyId: cursor.historyId,
              pageToken: required(data.nextPageToken),
            }
          : { historyId: required(data.historyId) };
        return { cursor: next, events, more: !!data.nextPageToken };
      },
    },
    {
      name: "calendar.changes",
      provider: "google-calendar",
      expiredCursorErrors: ["provider_http_410"],
      recoveryCursor() { return { recovering: true }; },
      request(resource, cursor) {
        return {
          operation: "calendar.events",
          input: {
            calendarId: resource,
            pageSize: 100,
            ...(cursor?.syncToken ? { syncToken: cursor.syncToken } : {}),
            ...(cursor?.pageToken ? { pageToken: cursor.pageToken } : {}),
          },
        };
      },
      parse(raw, resource, cursor) {
        const data = object(raw);
        if (data.items !== undefined && !Array.isArray(data.items))
          throw new ConnectorError("sync_response_invalid");
        const bootstrapping = !cursor?.syncToken && !cursor?.recovering;
        // Initial discovery establishes a cursor, not an automatic personal-calendar replica.
        const events = bootstrapping
          ? []
          : (data.items ?? []).map((event: any) => ({
              sourceId:
                "calendar:" +
                resource +
                ":" +
                required(event.id) +
                ":" +
                required(event.etag ?? event.updated ?? (event.status === "cancelled" ? "cancelled" : undefined)),
              type:
                event.status === "cancelled"
                  ? "calendar.event_cancelled"
                  : cursor?.recovering ? "calendar.event_resynced" : "calendar.event_changed",
              content: { calendarId: resource, event: cursor?.recovering
                ? { id: event.id, etag: event.etag, updated: event.updated, status: event.status }
                : event },
            }));
        const next: SourceCursor = data.nextPageToken
          ? {
              ...(cursor?.syncToken ? { syncToken: cursor.syncToken } : {}),
              ...(cursor?.recovering ? { recovering: true } : {}),
              pageToken: required(data.nextPageToken),
            }
          : { syncToken: required(data.nextSyncToken) };
        return { cursor: next, events, more: !!data.nextPageToken };
      },
    },
    {
      name: "calendar.selected-event",
      provider: "google-calendar",
      request(resource) {
        return { operation: "calendar.get", input: selectedCalendarEvent(resource) };
      },
      parse(raw, resource, cursor) {
        const { calendarId, eventId } = selectedCalendarEvent(resource);
        const event = object(raw);
        const binding = bindingOf(event);
        if (!binding || event.id !== eventId || (cursor?.eventBinding !== undefined && cursor.eventBinding !== JSON.stringify(binding)))
          throw new ConnectorError("sync_response_invalid");
        const etag = required(event.etag);
        const events = cursor?.etag === etag ? [] : [{
          sourceId: JSON.stringify(["calendar.selected-event", calendarId, eventId, etag]),
          type: event.status === "cancelled" ? "calendar.event_cancelled" : "calendar.event_changed",
          content: { calendarId, event },
        }];
        return { cursor: { etag, eventBinding: JSON.stringify(binding) }, events };
      },
    },
    {
      name: "drive.changes",
      provider: "google-drive",
      expiredCursorErrors: ["provider_http_410"],
      request(_resource, cursor) {
        return cursor?.pageToken
          ? {
              operation: "drive.changes",
              input: { pageToken: cursor.pageToken },
            }
          : { operation: "drive.startCursor", input: {} };
      },
      parse(raw, _resource, cursor) {
        const data = object(raw);
        if (!cursor)
          return {
            cursor: { pageToken: required(data.startPageToken) },
            events: [],
          };
        if (data.changes !== undefined && !Array.isArray(data.changes))
          throw new ConnectorError("sync_response_invalid");
        return {
          cursor: {
            pageToken: required(data.nextPageToken ?? data.newStartPageToken),
          },
          more: !!data.nextPageToken,
          events: (data.changes ?? []).map((change: any) => ({
            sourceId:
              "drive:" +
              required(change.fileId) +
              ":" +
              required(change.time) +
              ":" +
              (change.file?.version ?? "") +
              ":" +
              !!change.removed,
            type: change.removed ? "drive.file_removed" : "drive.file_changed",
            content: change,
          })),
        };
      },
    },
  ];
}
