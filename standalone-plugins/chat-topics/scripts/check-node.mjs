import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

try {
  const Database = require("better-sqlite3");
  const db = new Database(":memory:");
  db.close();
} catch (error) {
  console.error(
    `Chat Topics tests could not load better-sqlite3 under Node ${process.versions.node}: ${
      error instanceof Error ? error.message : String(error)
    }. Rebuild native modules or switch Node versions and retry.`,
  );
  process.exit(1);
}
