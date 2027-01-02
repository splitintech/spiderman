import { z } from "zod";
import { ConnectorError } from "@splitin/spiderman-contracts";
import type { SyncSource } from "@splitin/spiderman-core";

const messages = z.object({
  data: z
    .array(
      z.object({
        guid: z.string().min(1).max(1000),
        dateCreated: z.number().int().nonnegative(),
        isFromMe: z.boolean(),
      }),
    )
    .max(100),
});

/** Poll one explicitly enrolled chat and deduplicate the provider's stable message IDs. */
export function imessageSyncSource(): SyncSource {
  return {
    provider: "imessage",
    name: "imessage.incoming",
    request(chatGuid, cursor) {
      return {
        operation: "message.changes",
        input: {
          chatGuid,
          ...(cursor ? { after: cursor.after, offset: cursor.offset } : {}),
        },
      };
    },
    parse(raw, chatGuid, cursor) {
      const page = messages.safeParse(raw);
      if (!page.success) throw new ConnectorError("sync_response_invalid");
      if (!cursor) {
        const baseline = page.data.data[0]?.dateCreated ?? 0;
        return {
          cursor: { baseline, after: baseline, offset: 0, high: baseline },
          events: [],
        };
      }
      const baseline = Number(cursor.baseline);
      const high = Math.max(
        Number(cursor.high),
        ...page.data.data.map((message) => message.dateCreated),
      );
      const more = page.data.data.length === 100;
      return {
        cursor: {
          baseline,
          after: more ? Number(cursor.after) : Math.max(baseline, high - 60000),
          offset: more ? Number(cursor.offset) + page.data.data.length : 0,
          high,
        },
        more,
        events: page.data.data
          .filter(
            (message) => !message.isFromMe && message.dateCreated > baseline,
          )
          .map((message) => ({
            sourceId: message.guid,
            type: "message.received",
            content: { chatGuid, ...message },
          })),
      };
    },
  };
}
