import { matchesBinding } from "./occurrence.js";
import type { ReconciliationStrategy } from "@splitin/spiderman-core";
type CalendarTime = {date?: string; dateTime?: string; timeZone?: string};
type CalendarChange = {summary?: string; start?: CalendarTime; end?: CalendarTime};
type CalendarRecord = CalendarChange & {
  id?: string; etag?: string; status?: string; extendedProperties?: {private?: {spidermanAction?: string}};
};

export function matchesCalendarPatch(raw: unknown, actionId: string, input: Record<string, unknown>) {
  const data = raw as CalendarRecord | null;
  const patch = input.patch as CalendarChange | undefined;
  if (!data || !patch || !matchesBinding(raw, input.eventId, input.eventBinding) || data.status === "cancelled"
      || typeof data.etag !== "string" || !data.etag || data.etag === input.etag
      || data.extendedProperties?.private?.spidermanAction !== actionId) return false;
  if (patch.summary !== undefined && data.summary !== patch.summary) return false;
  const matchesTime = (expected?: CalendarTime, actual?: CalendarTime) => {
    if (!expected) return true;
    if (!actual) return false;
    if (expected.date !== undefined) return actual.date === expected.date && !actual.dateTime;
    return !!expected.dateTime && !!actual.dateTime && !actual.date
      && Date.parse(expected.dateTime) === Date.parse(actual.dateTime)
      && (!expected.timeZone || actual.timeZone === expected.timeZone);
  };
  return matchesTime(patch.start, data.start) && matchesTime(patch.end, data.end);
}

export function googleReconciliationStrategies(): ReconciliationStrategy[] {
  return [
    {
      provider: "gmail",
      operations: ["mail.send", "mail.reply", "mail.forward"],
      request(action) {
        return { operation: "mail.reconcile", input: { actionId: action.id } };
      },
      resolve(raw, action) {
        const data = raw as { matchedActionId?: string; providerId?: string };
        if (
          data.matchedActionId === action.id &&
          typeof data.providerId === "string" &&
          data.providerId
        )
          return { providerId: data.providerId, data };
      },
    },
    {
      provider: "google-calendar",
      operations: ["calendar.create", "calendar.update", "calendar.patch"],
      request(action, input) {
        return {
          operation: "calendar.get",
          input: {
            calendarId: input.calendarId,
            eventId: input.eventId ?? action.id.slice(0, 32),
          },
        };
      },
      resolve(raw, action, input) {
        if (action.operation === "calendar.patch") {
          if (matchesCalendarPatch(raw, action.id, input)) return { providerId: String(input.eventId), data: raw };
          return;
        }
        const data = raw as {
          id?: string;
          extendedProperties?: { private?: { spidermanAction?: string } };
        };
        if (
          data.id === (input.eventId ?? action.id.slice(0, 32)) &&
          data.extendedProperties?.private?.spidermanAction === action.id
        )
          return { providerId: data.id, data };
      },
    },
  ];
}
