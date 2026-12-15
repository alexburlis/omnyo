import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { boot, startInput } from "./device-contract";

const lease = startInput.extend({
  revision: z.number().int().positive(),
  owner: z.string(),
  boot: boot.nullable(),
  state: z.enum(["launching", "active", "dispatch", "stopped", "reconcile-required"]),
  consumers: z.array(z.object({ id: z.string(), thread: z.string() })),
  participants: z.array(z.string()),
  keep: z.boolean(),
  lastCheck: z.number().nullable(),
  idleSince: z.number().nullable(),
  nextStopAt: z.number().nullable(),
  reason: z.string(),
  updatedAt: z.number(),
});

export type Lease = z.infer<typeof lease>;

export type DeviceStore = { list: () => Lease[]; save: (row: Lease) => void };

export const DEVICE_MIGRATIONS = [
  "CREATE TABLE device_boots (id TEXT PRIMARY KEY, target TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, value TEXT NOT NULL)",
  "CREATE UNIQUE INDEX device_live ON device_boots(target) WHERE state <> 'stopped'",
  "CREATE TABLE device_events (event INTEGER PRIMARY KEY, id TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT NOT NULL)",
];

export function createDeviceStore(db: ReturnType<PluginApi["storage"]["database"]>): DeviceStore {
  const rows = db.prepare<[], { value: string }>(
    "SELECT value FROM device_boots ORDER BY rowid DESC",
  );

  const insert = db.prepare<[string, string, number, string, string]>(
    "INSERT INTO device_boots VALUES(?,?,?,?,?)",
  );

  const update = db.prepare<[number, string, string, string, number]>(
    "UPDATE device_boots SET revision=?,state=?,value=? WHERE id=? AND revision=?",
  );

  const event = db.prepare<[string, number, string, string]>(
    "INSERT INTO device_events(id,at,state,reason) VALUES(?,?,?,?)",
  );

  const trim = db.prepare(
    "DELETE FROM device_events WHERE event NOT IN (SELECT event FROM device_events ORDER BY event DESC LIMIT 500)",
  );

  const prune = db.prepare(
    "DELETE FROM device_boots WHERE state='stopped' AND id NOT IN (SELECT id FROM device_boots WHERE state='stopped' ORDER BY rowid DESC LIMIT 100)",
  );

  return {
    list: () => rows.all().map((r) => lease.parse(JSON.parse(r.value))),
    save: db.transaction((input: Lease) => {
      const r = lease.parse(input);
      const data = JSON.stringify(r);

      if (r.revision === 1)
        insert.run(r.id, JSON.stringify([r.hostId, r.backend, r.deviceId]), 1, r.state, data);
      else if (update.run(r.revision, r.state, data, r.id, r.revision - 1).changes !== 1)
        throw Error("Device lease changed");
      event.run(r.id, r.updatedAt, r.state, r.reason);
      trim.run();
      prune.run();
    }),
  };
}
