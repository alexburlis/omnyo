import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection } from "../../src/connection.js";
import type {
  DbConnection,
  CreateConnectionOptions,
} from "../../src/connection.js";
import {
  findThreadSearchMatches,
  hydrateThreadSearchMatches,
  type SearchThreadsWithPendingInteractionStateArgs,
} from "../../src/data/threads.js";
import { migrate } from "../../src/migrate.js";

const dbPackageRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

let migratedTemplate: Buffer | null = null;

function resolveGitCommonCacheDirSync(startDir: string): string | null {
  let current = resolve(startDir);

  while (true) {
    const dotGit = join(current, ".git");

    if (existsSync(dotGit)) {
      const info = statSync(dotGit);

      if (info.isDirectory()) {
        return join(dotGit, "omnyo-cache", "sqlite-template-v1");
      }

      if (info.isFile()) {
        const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(dotGit, "utf8"));

        if (match?.[1]) {
          const gitDir = resolve(current, match[1].trim());
          const commonDirFile = join(gitDir, "commondir");

          const gitCommonDir = existsSync(commonDirFile)
            ? resolve(gitDir, readFileSync(commonDirFile, "utf8").trim())
            : gitDir;

          return join(gitCommonDir, "omnyo-cache", "sqlite-template-v1");
        }
      }
    }

    const parent = dirname(current);

    if (parent === current) return null;
    current = parent;
  }
}

export function computeDbMigrationsHashSync(): string {
  const drizzleDir = join(dbPackageRoot, "drizzle");
  const hash = createHash("sha256");

  const journalPath = join(drizzleDir, "meta", "_journal.json");

  if (existsSync(journalPath)) {
    hash.update(readFileSync(journalPath));
  }

  for (const name of readdirSync(drizzleDir).sort()) {
    if (!name.endsWith(".sql")) continue;
    hash.update(name);
    hash.update(readFileSync(join(drizzleDir, name)));
  }

  const migratePath = join(dbPackageRoot, "src", "migrate.ts");

  if (existsSync(migratePath)) {
    hash.update(readFileSync(migratePath));
  }

  return hash.digest("hex");
}

export function getOrBuildCachedSqliteTemplateBuffer(
  variant: string,
  buildFn: () => Buffer,
): Buffer {
  const cacheDir =
    process.env.OMNYO_SQLITE_TEMPLATE_CACHE === "0"
      ? null
      : resolveGitCommonCacheDirSync(dbPackageRoot);

  if (cacheDir !== null) {
    const cacheFile = join(
      cacheDir,
      `${variant}-${computeDbMigrationsHashSync()}.sqlite`,
    );

    if (existsSync(cacheFile)) {
      try {
        const buf = readFileSync(cacheFile);

        if (buf.length > 0) return buf;
      } catch {}
    }

    const buf = buildFn();

    try {
      mkdirSync(cacheDir, { recursive: true });
      const tmpFile = `${cacheFile}.${process.pid}.${randomUUID()}.tmp`;
      writeFileSync(tmpFile, buf);
      renameSync(tmpFile, cacheFile);
    } catch {
      try {
        for (const f of readdirSync(cacheDir)) {
          if (f.includes(`.${process.pid}.`) && f.endsWith(".tmp")) {
            rmSync(join(cacheDir, f), { force: true });
          }
        }
      } catch {}
    }

    return buf;
  }

  return buildFn();
}

function getMigratedTemplate(): Buffer {
  if (migratedTemplate === null) {
    migratedTemplate = getOrBuildCachedSqliteTemplateBuffer("db", () => {
      const db = createConnection(":memory:");

      try {
        migrate(db);

        return db.$client.serialize();
      } finally {
        db.$client.close();
      }
    });
  }

  return migratedTemplate;
}

export function prepareMigratedConnectionTemplate(): void {
  getMigratedTemplate();
}

export function createMigratedConnection(
  options: CreateConnectionOptions = {},
): DbConnection {
  return createConnection(getMigratedTemplate(), options);
}

export function searchThreadsWithPendingInteractionState(
  db: DbConnection,
  args: SearchThreadsWithPendingInteractionStateArgs,
) {
  return hydrateThreadSearchMatches(db, findThreadSearchMatches(db, args));
}
