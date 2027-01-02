import { ConnectorError } from "@splitin/spiderman-contracts";
import type { PersonalDeviceFactory } from "./personal-session.js";

const quiet = {
  level: "silent",
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  child() {
    return quiet;
  },
};

function withAbort<T>(work: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new ConnectorError("personal_device_timeout"));
    signal.addEventListener("abort", abort, { once: true });
  });
  return Promise.race([work, cancelled]).finally(() =>
    signal.removeEventListener("abort", abort),
  );
}

/** Official Baileys 7.4.0 linked-device flow. The vault owns all authentication storage. */
export function baileysDevice(): PersonalDeviceFactory {
  const load = () => import("@whiskeysockets/baileys");
  return {
    codec: load,
    async open({ auth, signal, expectedPhone, save, onCode, onInbound }) {
      const {
        default: makeWASocket,
        Browsers,
        DisconnectReason,
        jidDecode,
      } = await load();
      const sock = makeWASocket({
        auth,
        autoConnect: false,
        browser: Browsers.macOS("Chrome"),
        logger: quiet,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        emitOwnEvents: false,
      });
      let requesting = false;
      let failure: unknown;
      let writes = Promise.resolve();
      let notificationsReady!: () => void;
      const notifications = new Promise<void>((resolve) => {
        notificationsReady = resolve;
      });
      let rejectConnection!: (error: unknown) => void;
      const failed = new Promise<never>((_, reject) => {
        rejectConnection = reject;
      });
      void failed.catch(() => {});
      const track = (work: () => Promise<void>) => {
        writes = writes.then(work).catch((error) => {
          failure = error;
          rejectConnection(error);
        });
      };
      sock.ev.on("creds.update", (creds) => track(() => save(creds)));
      sock.ev.on(
        "connection.update",
        ({ qr, receivedPendingNotifications }) => {
          if (receivedPendingNotifications) notificationsReady();
          if (!qr || !onCode || requesting || auth.creds.registered) return;
          requesting = true;
          void sock
            .requestPairingCode(expectedPhone.slice(1))
            .then(onCode, (error) => {
              rejectConnection(error);
            });
        },
      );
      const peer = (id: string | undefined | null) => {
        if (!id) return;
        const parsed = jidDecode(id);
        if (
          parsed?.server === "s.whatsapp.net" &&
          /^[1-9]\d{7,14}$/.test(parsed.user)
        )
          return "+" + parsed.user;
      };
      if (onInbound)
        sock.ev.on("messages.upsert", ({ messages }) => {
          for (const incoming of messages) {
            const from =
                peer(incoming.key.remoteJidAlt) ?? peer(incoming.key.remoteJid),
              id = incoming.key.id,
              content = incoming.message;
            if (!from || !id || incoming.key.fromMe || !content) continue;
            const value =
              content.conversation ??
              content.extendedTextMessage?.text ??
              content.imageMessage?.caption ??
              content.videoMessage?.caption;
            const text =
              typeof value === "string" ? value.slice(0, 10000) : undefined;
            const type = content.imageMessage
              ? "image"
              : content.videoMessage
                ? "video"
                : content.audioMessage
                  ? "audio"
                  : text
                    ? "text"
                    : undefined;
            if (type) track(() => onInbound({ id, from, type, text }));
          }
        });
      const abort = () => {
        void sock.destroy().catch(() => {});
      };
      signal.addEventListener("abort", abort, { once: true });
      const close = async () => {
        signal.removeEventListener("abort", abort);
        await sock.destroy();
        await writes;
      };
      try {
        await withAbort(Promise.race([sock.connect(), failed]), signal);
        const accountId = peer(sock.user?.id ?? sock.authState.creds.me?.id);
        if (!accountId)
          throw new ConnectorError("personal_paired_account_unverified");
        const check = async () => {
          signal.throwIfAborted();
          await writes;
          if (failure) throw new ConnectorError("personal_session_save_failed");
        };
        await check();
        return {
          accountId,
          async catchUp() {
            await withAbort(Promise.race([notifications, failed]), signal);
            await check();
          },
          async send(recipient, content, guard) {
            await check();
            await guard?.();
            signal.throwIfAborted();
            let sent;
            try {
              sent = await withAbort(
                sock.sendMessage(recipient.slice(1) + "@s.whatsapp.net", content),
                signal,
              );
              await check();
            } catch {
              throw new ConnectorError("personal_send_uncertain", true);
            }
            if (!sent?.key.id)
              throw new ConnectorError("send_receipt_missing", true);
            return sent.key.id;
          },
          logout: () => withAbort(sock.logout(), signal),
          close,
        };
      } catch (error) {
        await close().catch(() => {});
        const status = (error as { output?: { statusCode?: number } })?.output
          ?.statusCode;
        if (
          status === DisconnectReason.loggedOut ||
          status === DisconnectReason.forbidden
        )
          throw new ConnectorError("personal_device_revoked");
        if (error instanceof ConnectorError) throw error;
        throw new ConnectorError("personal_device_unavailable");
      }
    },
  };
}
