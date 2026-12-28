import crypto from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  MAX_STORED_SNAPSHOTS,
  configSchema,
  rpcContract,
  snapshotPayloadSchema,
  snapshotSectionNames,
  snapshotSectionSchema,
  targetSchema,
  type Config,
  type SavedSnapshotRef,
  type SnapshotPayload,
  type SnapshotSummary,
  type StoredSnapshot,
} from "./contract";
import { selectionName } from "./selection";

const MAX_SNAPSHOT_JSON_BYTES = 256 * 1024;

const DEFAULT_SNAPSHOT_LIST_LIMIT = 20;

const SNAPSHOT_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS click_snapshots (
    id TEXT PRIMARY KEY,
    captured_at TEXT NOT NULL,
    captured_at_ms INTEGER NOT NULL,
    pathname TEXT NOT NULL,
    thread_id TEXT,
    element_summary TEXT NOT NULL,
    tag TEXT NOT NULL,
    role TEXT NOT NULL,
    payload_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_click_snapshots_captured_at_ms
    ON click_snapshots (captured_at_ms DESC)`,
];

const snapshotRowSchema = z.object({
  id: z.string(),
  captured_at: z.string(),
  captured_at_ms: z.number(),
  pathname: z.string(),
  thread_id: z.string().nullable(),
  element_summary: z.string(),
  tag: z.string(),
  role: z.string(),
  payload_json: z.string(),
});

const snapshotSummaryRowSchema = snapshotRowSchema.omit({
  captured_at_ms: true,
  payload_json: true,
});

function parseFlag(args: string[], flag: string) {
  const rest: string[] = [];
  let value: string | null = null;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === flag && index + 1 < args.length) {
      value = args[index + 1] ?? null;
      index += 1;
      continue;
    }

    if (arg !== undefined && arg.startsWith(`${flag}=`)) {
      value = arg.slice(flag.length + 1);
      continue;
    }

    if (arg !== undefined) rest.push(arg);
  }

  return { value, rest };
}

export default function plugin(api: PluginApi) {
  let dbInitialized = false;

  function openSnapshotsDb() {
    const db = api.storage.database();

    if (!dbInitialized) {
      api.storage.migrate(db, SNAPSHOT_MIGRATIONS);
      dbInitialized = true;
    }

    return db;
  }

  async function read(): Promise<Config | null> {
    const stored = await api.storage.kv.get<Config>("config");

    return stored === undefined ? null : configSchema.parse(stored);
  }

  async function save(config: Config): Promise<Config> {
    const target = await api.sdk.environments.get({ environmentId: config.environmentId });

    if (target.status !== "ready" || target.path === null)
      throw new Error("Choose a ready folder.");
    await api.storage.kv.set("config", config);
    api.realtime.publish("config-changed", null);

    return config;
  }

  function saveSnapshot(input: SnapshotPayload): SavedSnapshotRef {
    const payload = snapshotPayloadSchema.parse(input);
    const serialized = JSON.stringify(payload);

    if (Buffer.byteLength(serialized, "utf8") > MAX_SNAPSHOT_JSON_BYTES) {
      throw new Error("Snapshot payload exceeds maximum size.");
    }

    const db = openSnapshotsDb();

    // Retrying the same click must not consume another slot in the bounded history.
    const existing = db
      .prepare(
        "SELECT id FROM click_snapshots WHERE captured_at_ms = ? AND payload_json = ? LIMIT 1",
      )
      .get(payload.capturedAtMs, serialized);

    if (existing !== undefined) {
      return {
        id: snapshotRowSchema.pick({ id: true }).parse(existing).id,
        capturedAt: payload.capturedAt,
      };
    }

    const id = `snap_${crypto.randomBytes(6).toString("hex")}`;
    const summary = selectionName(payload.selection);

    db.prepare(
      `INSERT INTO click_snapshots (
        id, captured_at, captured_at_ms, pathname, thread_id, element_summary, tag, role, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      payload.capturedAt,
      payload.capturedAtMs,
      payload.selection.pathname,
      payload.selection.threadId,
      summary,
      payload.selection.tag,
      payload.selection.role,
      serialized,
    );

    db.prepare(
      `DELETE FROM click_snapshots WHERE id NOT IN (
        SELECT id FROM click_snapshots ORDER BY captured_at_ms DESC, rowid DESC LIMIT ?
      )`,
    ).run(MAX_STORED_SNAPSHOTS);

    return { id, capturedAt: payload.capturedAt };
  }

  function getSnapshot(id: string): StoredSnapshot | null {
    const db = openSnapshotsDb();

    const rawRow = db
      .prepare(
        `SELECT id, captured_at, captured_at_ms, pathname, thread_id, element_summary, tag, role, payload_json
         FROM click_snapshots
         WHERE id = ?`,
      )
      .get(id);

    if (rawRow === undefined) return null;

    const row = snapshotRowSchema.parse(rawRow);
    const payload = snapshotPayloadSchema.parse(JSON.parse(row.payload_json));

    return {
      ...payload,
      id: row.id,
    };
  }

  function listSnapshots(limit = DEFAULT_SNAPSHOT_LIST_LIMIT): SnapshotSummary[] {
    const bounded = Math.max(1, Math.min(100, Math.trunc(limit)));
    const db = openSnapshotsDb();

    const rawRows = db
      .prepare(
        `SELECT id, captured_at, pathname, thread_id, element_summary, tag, role
         FROM click_snapshots
         ORDER BY captured_at_ms DESC, rowid DESC
         LIMIT ?`,
      )
      .all(bounded);

    return z
      .array(snapshotSummaryRowSchema)
      .parse(rawRows)
      .map((row) => ({
        id: row.id,
        capturedAt: row.captured_at,
        pathname: row.pathname,
        threadId: row.thread_id,
        elementSummary: row.element_summary,
        tag: row.tag,
        role: row.role,
      }));
  }

  api.rpc.register(rpcContract, {
    config: read,
    save,
    targets: async () => {
      const [environments, projectsResult, hostsResult] = await Promise.all([
        api.sdk.environments.list({ status: "ready" }),
        api.sdk.projects?.list
          ? api.sdk.projects.list().then(
              (value) => value,
              () => [],
            )
          : Promise.resolve([]),
        api.sdk.hosts?.list
          ? api.sdk.hosts.list().then(
              (value) => value,
              () => [],
            )
          : Promise.resolve([]),
      ]);

      const projectNameById = new Map(projectsResult.map((project) => [project.id, project.name]));

      const hostNameById = new Map(hostsResult.map((host) => [host.id, host.name]));

      return environments.flatMap((environment) => {
        if (environment.path === null) return [];

        const projectName = projectNameById.get(environment.projectId);
        const hostName = hostNameById.get(environment.hostId);

        const target: z.infer<typeof targetSchema> = {
          id: environment.id,
          projectId: environment.projectId,
          path: environment.path,
          name: environment.name ?? environment.path,
        };

        if (projectName !== undefined) target.projectName = projectName;

        if (environment.hostId) target.hostId = environment.hostId;

        if (hostName !== undefined) target.hostName = hostName;

        if (environment.isWorktree !== undefined) target.isWorktree = environment.isWorktree;

        if (environment.branchName !== undefined) target.branchName = environment.branchName;

        if (environment.environmentProviderId) {
          target.environmentProviderId = environment.environmentProviderId;
        }

        return [target];
      });
    },
    saveSnapshot: (payload) => saveSnapshot(payload),
    snapshot: ({ id }) => getSnapshot(id),
    snapshots: (input) => listSnapshots(input?.limit ?? DEFAULT_SNAPSHOT_LIST_LIMIT),
  });

  api.cli.register({
    name: "self-improvement",
    summary: "Inspect or configure element-to-chat defaults and click-time UI snapshots",
    commands: [
      { name: "config", summary: "Show defaults", usage: "omnyo self-improvement config [--json]" },
      {
        name: "configure",
        summary: "Set defaults",
        usage: "omnyo self-improvement configure '<JSON>' [--json]",
      },
      {
        name: "targets",
        summary: "List ready folders",
        usage: "omnyo self-improvement targets [--json]",
      },
      {
        name: "snapshots",
        summary: "List recent click-time UI snapshots",
        usage: "omnyo self-improvement snapshots [--limit <n>] [--json]",
      },
      {
        name: "snapshot",
        summary: "Inspect a click-time UI snapshot by id",
        usage: `omnyo self-improvement snapshot <id> [--section ${snapshotSectionNames.join("|")}] [--json]`,
      },
    ],
    async run(argv) {
      const args = argv.filter((arg) => arg !== "--json");

      if (args[0] === "config") return { exitCode: 0, stdout: JSON.stringify(await read()) };

      if (args[0] === "configure" && args.length === 2) {
        const config = configSchema.parse(JSON.parse(args[1] ?? ""));

        return { exitCode: 0, stdout: JSON.stringify(await save(config)) };
      }

      if (args[0] === "targets") {
        const environments = await api.sdk.environments.list({ status: "ready" });

        return {
          exitCode: 0,
          stdout: JSON.stringify(
            environments.flatMap((environment) =>
              environment.path === null
                ? []
                : [
                    {
                      id: environment.id,
                      path: environment.path,
                      projectId: environment.projectId,
                    },
                  ],
            ),
          ),
        };
      }

      if (args[0] === "snapshots") {
        const { value: limitArg, rest } = parseFlag(args.slice(1), "--limit");

        if (rest.length > 0) {
          return {
            exitCode: 1,
            stderr: "Usage: omnyo self-improvement snapshots [--limit <n>] [--json]",
          };
        }

        const limit =
          limitArg === null ? DEFAULT_SNAPSHOT_LIST_LIMIT : Number.parseInt(limitArg, 10);

        if (!Number.isFinite(limit) || limit < 1 || limit > 100) {
          return { exitCode: 1, stderr: "--limit must be an integer between 1 and 100." };
        }

        return { exitCode: 0, stdout: JSON.stringify(listSnapshots(limit), null, 2) };
      }

      if (args[0] === "snapshot") {
        const { value: sectionArg, rest } = parseFlag(args.slice(1), "--section");
        const id = rest[0];

        if (!id || rest.length !== 1) {
          return {
            exitCode: 1,
            stderr: `Usage: omnyo self-improvement snapshot <id> [--section ${snapshotSectionNames.join("|")}] [--json]`,
          };
        }

        const snapshot = getSnapshot(id);

        if (!snapshot) {
          return { exitCode: 1, stderr: `Snapshot not found: ${id}` };
        }

        if (sectionArg !== null) {
          const parsedSection = snapshotSectionSchema.safeParse(sectionArg);

          if (!parsedSection.success) {
            return {
              exitCode: 1,
              stderr: `Invalid section "${sectionArg}". Use one of: ${snapshotSectionNames.join(", ")}.`,
            };
          }

          return {
            exitCode: 0,
            stdout: JSON.stringify(
              {
                id: snapshot.id,
                capturedAt: snapshot.capturedAt,
                section: parsedSection.data,
                data: snapshot[parsedSection.data],
              },
              null,
              2,
            ),
          };
        }

        return { exitCode: 0, stdout: JSON.stringify(snapshot, null, 2) };
      }

      return {
        exitCode: 1,
        stderr: "Use config, configure '<JSON>', targets, snapshots, or snapshot <id>.",
      };
    },
  });
}
