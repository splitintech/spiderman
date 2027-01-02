import { z } from "zod";
import { ConnectorError } from "@splitin/spiderman-contracts";
import { digest, type SyncSource } from "@splitin/spiderman-core";

const queryResult = z.object({
  nextBatch: z.string().min(1).max(5000),
  roomOwner: z.string().min(1),
  timeline: z
    .object({
      limited: z.boolean().optional(),
      prev_batch: z.string().optional(),
      events: z
        .array(
          z.object({
            event_id: z.string().min(1).max(1000),
            type: z.string(),
            sender: z.string(),
            content: z.record(z.string(), z.json()),
          }),
        )
        .max(100),
    })
    .optional(),
});

export function matrixSyncSource(): SyncSource {
  return {
    name: "android-messages.incoming",
    provider: "android-messages",
    request(roomId, cursor) {
      return {
        operation: "message.changes",
        input: { roomId, ...(cursor ? { since: cursor.since } : {}) },
      };
    },
    parse(result, roomId, cursor) {
      const parsed = queryResult.safeParse(result);
      if (!parsed.success) throw new ConnectorError("sync_response_invalid");
      const { nextBatch, timeline } = parsed.data;
      const events: ReturnType<SyncSource["parse"]>["events"] = [];
      if (cursor && timeline) {
        if (timeline.limited)
          events.push({
            sourceId: "matrix:gap:" + digest({ roomId, nextBatch }),
            type: "sync.history_limited",
            content: { roomId, from: timeline.prev_batch ?? null },
          });
        for (const event of timeline.events)
          if (
            event.type === "m.room.message" &&
            event.sender !== parsed.data.roomOwner
          )
            events.push({
              sourceId: event.event_id,
              type: "message.received",
              content: { roomId, ...event },
            });
      }
      return { cursor: { since: nextBatch }, events };
    },
  };
}
