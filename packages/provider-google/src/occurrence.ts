import { z } from "zod";

export const calendarEventBinding = z.object({
  eventId: z.string().min(1).max(300),
  recurringEventId: z.string().min(1).max(300).optional(),
  originalStartTime: z.string().min(1).max(60).optional(),
}).strict().refine(b => !!b.recurringEventId === !!b.originalStartTime && b.recurringEventId !== b.eventId);
type Binding = z.infer<typeof calendarEventBinding>;

function slot(raw: Record<string, unknown>): string | undefined {
  if (typeof raw.date === "string" && raw.dateTime === undefined && /^\d{4}-\d{2}-\d{2}$/.test(raw.date)) {
    const date = new Date(raw.date + "T00:00:00Z");
    if (Number.isFinite(date.valueOf()) && date.toISOString().startsWith(raw.date + "T")) return raw.date;
  }
  if (typeof raw.dateTime !== "string" || raw.date !== undefined) return;
  const parsed = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})?$/i.exec(raw.dateTime);
  if (!parsed) return;
  const [, local, fraction = "", offset] = parsed;
  let epoch: number;
  if (offset) epoch = Date.parse(local + offset);
  else {
    if (typeof raw.timeZone !== "string") return;
    // Find the offsets on both sides of a timezone transition. An unqualified
    // local time in a repeated or skipped hour cannot identify one series slot.
    const wall = Date.parse(local + "Z");
    if (!Number.isFinite(wall)) return;
    const format = new Intl.DateTimeFormat("en-GB", {timeZone: raw.timeZone, hourCycle: "h23",
      year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit"});
    const wallTime = (time: number) => {
      const p = Object.fromEntries(format.formatToParts(time).map(x => [x.type, x.value]));
      return Date.parse(p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute + ":" + p.second + "Z");
    };
    const day = 86400000;
    const candidates = new Set([wall - day, wall, wall + day].map(t => wall - (wallTime(t) - t)));
    const valid = [...candidates].filter(t => wallTime(t) === wall);
    if (valid.length !== 1 || valid[0] === undefined) return;
    epoch = valid[0];
  }
  if (!Number.isFinite(epoch)) return;
  return new Date(epoch).toISOString().slice(0, 19) + (Number(fraction) ? "." + fraction.padEnd(6, "0") : "") + "Z";
}

export function bindingOf(raw: unknown): Binding | undefined {
  if (!raw || typeof raw !== "object") return;
  const data = raw as Record<string, unknown>;
  if (typeof data.id !== "string" || !data.id || "recurrence" in data) return;
  if (!("recurringEventId" in data) && !("originalStartTime" in data)) return {eventId: data.id};
  if (typeof data.recurringEventId !== "string" || !data.recurringEventId || data.recurringEventId === data.id ||
      !data.originalStartTime || typeof data.originalStartTime !== "object") return;
  try {
    const originalStartTime = slot(data.originalStartTime as Record<string, unknown>);
    if (originalStartTime) return {eventId: data.id, recurringEventId: data.recurringEventId, originalStartTime};
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
}

export function matchesBinding(raw: unknown, eventId: unknown, expected?: unknown): boolean {
  const actual = bindingOf(raw);
  if (!actual || actual.eventId !== eventId) return false;
  if (expected === undefined) return !actual.recurringEventId;
  const parsed = calendarEventBinding.safeParse(expected);
  return parsed.success && parsed.data.eventId === actual.eventId &&
    parsed.data.recurringEventId === actual.recurringEventId && parsed.data.originalStartTime === actual.originalStartTime;
}
