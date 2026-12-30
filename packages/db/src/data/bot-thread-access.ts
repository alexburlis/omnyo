import { sql, type SQL } from "drizzle-orm";
import { getSqliteClient, type DbQueryConnection } from "../connection.js";

type Marker = { scope: string | null; digest: string | null; owner: string };

type ProtectionReader = {
  read: (id: string) => Marker | undefined;
  ordinary: SQL;
};

const readers = new WeakMap<object, ProtectionReader>();

function protectionReader(db: DbQueryConnection) {
  const client = getSqliteClient(db);
  const cached = readers.get(client);

  if (cached) return cached;

  const scope = "threads.protection_scope_json";
  const digest = "threads.protection_digest";

  const query = client.prepare<[string], Marker>(
    `SELECT ${scope} AS scope, ${digest} AS digest,owner_user_id AS owner FROM threads WHERE id=?`,
  );

  const reader: ProtectionReader = {
    read: (key) => query.get(key),
    ordinary: sql.raw(`${scope} IS NULL AND ${digest} IS NULL`),
  };

  readers.set(client, reader);

  return reader;
}

export function ordinaryThread(db: DbQueryConnection) {
  return protectionReader(db).ordinary;
}

export function isPrivateBotThread(db: DbQueryConnection, id: string) {
  const row = protectionReader(db).read(id);

  return !!row && (row.scope !== null || row.digest !== null);
}

export function mayReceiveThreadCallback(
  db: DbQueryConnection,
  sourceId: string | null,
  receiverId: string,
) {
  if (!sourceId) return false;
  const source = protectionReader(db).read(sourceId);
  const receiver = protectionReader(db).read(receiverId);

  return callbackMarkersMatch(source, receiver);
}

export function callbackMarkersMatch(
  source: Marker | null | undefined,
  receiver: Marker | undefined,
) {
  if (!source || !receiver || source.owner !== receiver.owner) return false;

  if (source.scope === null && source.digest === null)
    return receiver.scope === null && receiver.digest === null;

  return (
    !!source.scope &&
    !!source.digest &&
    source.scope === receiver.scope &&
    source.digest === receiver.digest
  );
}
