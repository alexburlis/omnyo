import { randomUUID } from "node:crypto";
import type { PluginApi, ComposerDraft } from "@omnyo/plugin-sdk";
import { promptSchema } from "./contract.js";

type PluginDatabase = ReturnType<PluginApi["storage"]["database"]>;

export const STARRED_PROMPT_MIGRATIONS = [
  `CREATE TABLE starred_prompts (
    id TEXT PRIMARY KEY,
    prompt_json TEXT NOT NULL,
    text TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS prompt_library_imports (
    source_id TEXT NOT NULL,
    prompt_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    PRIMARY KEY (source_id, prompt_id)
  )`,
];

const REVERSE_IMPORT_SOURCE_ID = "skill-discovery";

export interface StarredPrompt {
  id: string;
  prompt: ComposerDraft;
  createdAt: number;
  lastUsedAt: number | null;
}

interface StarredPromptRecord {
  id: string;
  prompt_json: string;
  created_at: number;
  last_used_at: number | null;
}

function fromRecord(record: StarredPromptRecord): StarredPrompt {
  const { text, mentions } = promptSchema.parse(JSON.parse(record.prompt_json));

  return {
    id: record.id,
    prompt: { text, mentions },
    createdAt: record.created_at,
    lastUsedAt: record.last_used_at,
  };
}

export interface StarredPromptStore {
  list(): StarredPrompt[];
  star(prompt: ComposerDraft, now: number): StarredPrompt | null;
  unstar(id: string): boolean;
  markUsed(id: string, now: number): void;
}

export function createStarredPromptStore(
  db: PluginDatabase,
  log?: Pick<PluginApi["log"], "warn">,
): StarredPromptStore {
  const listStatement = db.prepare<[], StarredPromptRecord>(
    `SELECT id, prompt_json, created_at, last_used_at
       FROM starred_prompts
      ORDER BY COALESCE(last_used_at, created_at) DESC, created_at DESC`,
  );

  const findByTextStatement = db.prepare<[string], StarredPromptRecord>(
    `SELECT id, prompt_json, created_at, last_used_at
       FROM starred_prompts WHERE text = ?`,
  );

  const deleteStatement = db.prepare(
    `DELETE FROM starred_prompts WHERE id = ?`,
  );

  const markUsedStatement = db.prepare(
    `UPDATE starred_prompts SET last_used_at = ? WHERE id = ?`,
  );

  const findByIdStatement = db.prepare<[string], StarredPromptRecord>(
    `SELECT id, prompt_json, created_at, last_used_at
       FROM starred_prompts WHERE id = ?`,
  );

  const importedStatement = db.prepare<[string, string], { target_id: string }>(
    `SELECT target_id FROM prompt_library_imports
      WHERE source_id = ? AND prompt_id = ?`,
  );

  const recordImportStatement = db.prepare(
    `INSERT INTO prompt_library_imports (source_id, prompt_id, target_id)
     VALUES (?, ?, ?)`,
  );

  const insertStatement = db.prepare(
    `INSERT INTO starred_prompts (id, prompt_json, text, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?)`,
  );

  const hasLegacyStage =
    db
      .prepare(
        `SELECT 1 FROM sqlite_master
          WHERE type = 'table' AND name = 'prompt_library_legacy_prompts'`,
      )
      .get() !== undefined;

  if (hasLegacyStage) {
    const stagedRows = db
      .prepare<
        [string],
        {
          prompt_id: string;
          prompt_json: string;
          created_at: number;
          last_used_at: number | null;
        }
      >(
        `SELECT prompt_id, prompt_json, created_at, last_used_at
           FROM prompt_library_legacy_prompts
          WHERE source_id = ?`,
      )
      .all(REVERSE_IMPORT_SOURCE_ID);

    db.transaction(() => {
      for (const row of stagedRows) {
        if (importedStatement.get(REVERSE_IMPORT_SOURCE_ID, row.prompt_id)) {
          continue;
        }

        let raw: unknown;

        try {
          raw = JSON.parse(row.prompt_json);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          log?.warn(
            "Skipped a staged prompt with invalid JSON. Its source is still available for recovery.",
          );
          continue;
        }

        const parsed = promptSchema.safeParse(raw);

        if (!parsed.success || parsed.data.text.trim().length === 0) {
          log?.warn(
            "Skipped an invalid staged prompt. Its source is still available for recovery.",
          );
          continue;
        }

        const { text, mentions } = parsed.data;
        const existing = findByTextStatement.get(text);

        const targetId =
          existing?.id ??
          (findByIdStatement.get(row.prompt_id) === undefined
            ? row.prompt_id
            : `prompt_${randomUUID()}`);

        if (existing === undefined) {
          insertStatement.run(
            targetId,
            JSON.stringify({ text, mentions }),
            text,
            row.created_at,
            row.last_used_at,
          );
        }

        recordImportStatement.run(
          REVERSE_IMPORT_SOURCE_ID,
          row.prompt_id,
          targetId,
        );
      }

      db.prepare(`UPDATE prompt_library_imports SET target_id = prompt_id
 WHERE source_id = ? AND target_id <> prompt_id
 AND EXISTS (SELECT 1 FROM starred_prompts WHERE id = prompt_library_imports.prompt_id)`).run(
        REVERSE_IMPORT_SOURCE_ID,
      );
    })();
  }

  const resolveId = (id: string) =>
    importedStatement.get(REVERSE_IMPORT_SOURCE_ID, id)?.target_id ?? id;

  return {
    list: () => listStatement.all().map(fromRecord),
    star({ text, mentions }, now) {
      if (text.trim().length === 0) return null;
      const existing = findByTextStatement.get(text);

      if (existing !== undefined) return fromRecord(existing);
      const id = `prompt_${randomUUID()}`;
      insertStatement.run(
        id,
        JSON.stringify({ text, mentions }),
        text,
        now,
        null,
      );

      return {
        id,
        prompt: { text, mentions },
        createdAt: now,
        lastUsedAt: null,
      };
    },
    unstar: (id) => deleteStatement.run(resolveId(id)).changes > 0,
    markUsed(id, now) {
      markUsedStatement.run(now, resolveId(id));
    },
  };
}
