import { randomUUID } from "node:crypto";
import type {
  AuthenticationState,
  SignalDataSet,
  SignalDataTypeMap,
} from "@whiskeysockets/baileys";
import { ConnectorError } from "@splitin/spiderman-contracts";
import { digest, owned, type Engine } from "@splitin/spiderman-core";

const recordKind = "whatsapp-personal-session";
const phone = /^\+[1-9]\d{7,14}$/;
type Baileys = typeof import("@whiskeysockets/baileys");
type State = { creds: AuthenticationState["creds"]; keys: SignalDataSet };
type SessionRow = {
  id: string;
  owner: string;
  expectedPhone: string;
  accountId?: string;
  secretRef: string;
  lease?: { id: string; until: number };
};
export type PersonalInbound = {
  id: string;
  from: string;
  type: string;
  text?: string;
};
export interface PersonalDevice {
  accountId: string;
  send(
    recipient: string,
    content:
      { text: string } | { image: Buffer; mimetype: string; caption?: string },
    guard?: () => Promise<void>,
  ): Promise<string>;
  catchUp(): Promise<void>;
  logout(): Promise<void>;
  close(): Promise<void>;
}
export interface PersonalDeviceFactory {
  codec(): Promise<Pick<Baileys, "initAuthCreds" | "BufferJSON" | "proto">>;
  open(input: {
    auth: AuthenticationState;
    signal: AbortSignal;
    save: (creds: Partial<AuthenticationState["creds"]>) => Promise<void>;
    expectedPhone: string;
    onCode?: (code: string) => void;
    onInbound?: (message: PersonalInbound) => Promise<void>;
  }): Promise<PersonalDevice>;
}

export class PersonalWhatsAppSessions {
  constructor(
    readonly engine: Engine,
    readonly factory: PersonalDeviceFactory,
  ) {}

  async pair(owner: string, number: string, onCode: (code: string) => void) {
    if (!owner || typeof number !== "string" || !phone.test(number))
      throw new ConnectorError("pairing_phone_invalid");
    if (
      (await this.list(owner)).some((session) => session.accountId === number)
    )
      throw new ConnectorError("personal_device_already_paired");
    const id = randomUUID();
    const { initAuthCreds, BufferJSON } = await this.factory.codec();
    const secretRef = await this.engine.vault.put(
      owner,
      "whatsapp-session:" + id,
      JSON.stringify({ creds: initAuthCreds(), keys: {} }, BufferJSON.replacer),
    );
    const row: SessionRow = { id, owner, expectedPhone: number, secretRef };
    await this.engine.store.transaction((tx) =>
      tx.put(recordKind, id, owner, row),
    );
    try {
      await this.withDevice(
        owner,
        id,
        AbortSignal.timeout(120000),
        async (_device, lease) => {
          await this.engine.store.transaction(async (tx) => {
            const current = owned(
              await tx.get<SessionRow>(recordKind, id),
              owner,
            );
            this.fence(current, lease);
            current.accountId = number;
            await tx.put(recordKind, id, owner, current);
          });
        },
        { onCode },
      );
    } catch (error) {
      await this.remove(owner, id);
      throw error;
    }
    return { id, accountId: number };
  }

  async list(owner: string) {
    const rows = await this.engine.store.transaction((tx) =>
      tx.list<SessionRow>(recordKind, owner),
    );
    return rows
      .filter((row) => row.accountId)
      .map(({ id, accountId }) => ({ id, accountId }));
  }

  async identity(owner: string, id: string) {
    const row = await this.engine.store.transaction(async (tx) =>
      owned(await tx.get<SessionRow>(recordKind, id), owner),
    );
    if (!row.accountId) throw new ConnectorError("personal_pairing_incomplete");
    return row.accountId;
  }

  async unpair(owner: string, id: string) {
    await this.identity(owner, id);
    try {
      await this.withDevice(owner, id, AbortSignal.timeout(30000), (device) =>
        device.logout(),
      );
    } catch (error) {
      if (
        !(error instanceof ConnectorError) ||
        error.code !== "personal_device_revoked"
      )
        throw error;
    }
    await this.remove(owner, id);
  }

  async withDevice<T>(
    owner: string,
    id: string,
    signal: AbortSignal,
    fn: (device: PersonalDevice, lease: string) => Promise<T>,
    callbacks: {
      onCode?: (code: string) => void;
      onInbound?: (message: PersonalInbound) => Promise<void>;
    } = {},
  ) {
    const lease = randomUUID();
    const row = await this.engine.store.transaction(async (tx) => {
      const current = owned(await tx.get<SessionRow>(recordKind, id), owner);
      if (current.lease && current.lease.until > this.engine.now())
        throw new ConnectorError("personal_device_busy");
      if (!current.accountId && !callbacks.onCode)
        throw new ConnectorError("personal_pairing_incomplete");
      current.lease = { id: lease, until: this.engine.now() + 150000 };
      await tx.put(recordKind, id, owner, current);
      return current;
    });
    let device: PersonalDevice | undefined;
    let tail = Promise.resolve();
    try {
      const { BufferJSON, proto } = await this.factory.codec();
      const serialized = await this.engine.vault.get<string>(
        owner,
        row.secretRef,
      );
      const state = JSON.parse(serialized, BufferJSON.reviver) as State;
      const save = (creds?: Partial<AuthenticationState["creds"]>) => {
        if (creds) Object.assign(state.creds, creds);
        const snapshot = JSON.stringify(state, BufferJSON.replacer);
        tail = tail.then(() => this.save(owner, id, lease, snapshot));
        return tail;
      };
      const auth: AuthenticationState = {
        creds: state.creds,
        keys: {
          get: <K extends keyof SignalDataTypeMap>(type: K, ids: string[]) =>
            Object.fromEntries(
              ids.flatMap((key) => {
                const category = state.keys[type];
                const value =
                  category && Object.hasOwn(category, key)
                    ? category[key]
                    : undefined;
                if (value == null) return [];
                const decoded =
                  type === "app-state-sync-key"
                    ? (proto.Message.AppStateSyncKeyData.fromObject(
                        value as Record<string, unknown>,
                      ) as unknown as SignalDataTypeMap[K])
                    : value;
                return [[key, decoded]];
              }),
            ),
          set: (changes) => {
            for (const [type, values] of Object.entries(changes)) {
              const category = type as keyof SignalDataTypeMap;
              const current = (state.keys[category] ??= Object.create(null));
              for (const [key, value] of Object.entries(values ?? {})) {
                if (value == null) delete current[key];
                else
                  Object.defineProperty(current, key, {
                    value,
                    writable: true,
                    configurable: true,
                    enumerable: true,
                  });
              }
            }
            return save();
          },
        },
      };
      device = await this.factory.open({
        auth,
        expectedPhone: row.expectedPhone,
        signal,
        ...callbacks,
        save,
      });
      if (device.accountId !== row.expectedPhone)
        throw new ConnectorError("personal_paired_account_mismatch");
      const result = await fn(device, lease);
      await save();
      return result;
    } finally {
      try {
        await device?.close();
        await tail;
      } finally {
        await this.engine.store.transaction(async (tx) => {
          const current = await tx.get<SessionRow>(recordKind, id);
          if (current?.owner === owner && current.lease?.id === lease) {
            delete current.lease;
            await tx.put(recordKind, id, owner, current);
          }
        });
      }
    }
  }

  private fence(row: SessionRow, lease: string) {
    if (row.lease?.id !== lease || row.lease.until <= this.engine.now())
      throw new ConnectorError("personal_device_lease_lost");
  }

  private async save(
    owner: string,
    id: string,
    lease: string,
    snapshot: string,
  ) {
    if (Buffer.byteLength(snapshot) > 20_000_000)
      throw new ConnectorError("personal_session_storage_limit");
    const ref = await this.engine.vault.put(
      owner,
      "whatsapp-session:" + id + ":" + randomUUID(),
      snapshot,
    );
    let previous: string;
    try {
      previous = await this.engine.store.transaction(async (tx) => {
        const row = owned(await tx.get<SessionRow>(recordKind, id), owner);
        this.fence(row, lease);
        const previous = row.secretRef;
        row.secretRef = ref;
        await tx.put(recordKind, id, owner, row);
        return previous;
      });
    } catch (error) {
      await this.engine.vault.delete(owner, ref);
      throw error;
    }
    await this.engine.vault.delete(owner, previous);
  }

  private async remove(owner: string, id: string) {
    const ref = await this.engine.store.transaction(async (tx) => {
      const row = owned(await tx.get<SessionRow>(recordKind, id), owner);
      if (row.lease && row.lease.until > this.engine.now())
        throw new ConnectorError("personal_device_busy");
      await tx.remove(recordKind, id);
      return row.secretRef;
    });
    await this.engine.vault.delete(owner, ref);
  }
}

export function personalInboundKey(message: PersonalInbound) {
  return digest({ peer: message.from, id: message.id });
}
