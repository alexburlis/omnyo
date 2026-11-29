import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { createLibraryStore } from "./library-store.ts";
import { createPromptLibraryProxy, promptCommands } from "./prompt-cli.ts";

function setup(t) {
  const db = new Database(":memory:");
  t.after(() => db.close());

  const rpcCalls = [];

  const api = {
    storage: {
      database: () => db,
      migrate: (database, statements) => statements.forEach((sql) => database.exec(sql)),
    },
    sdk: {
      plugins: {
        callRpc: async (call) => {
          rpcCalls.push(call);

          if (call.method === "listStarred") {
            return [
              {
                id: "p1",
                prompt: { text: "Saved star", mentions: [] },
                createdAt: 1,
                lastUsedAt: null,
              },
            ];
          }

          if (call.method === "search") {
            return { prompts: [] };
          }

          if (call.method === "star") {
            return { id: "p2" };
          }

          if (call.method === "unstar") {
            return { unstarred: call.input.id === "p2" };
          }

          return null;
        },
      },
    },
  };

  return {
    db,
    api,
    rpcCalls,
    library: createLibraryStore(api),
    proxy: createPromptLibraryProxy(api),
  };
}

test("proxies prompt RPCs and CLI commands to omnyo--prompt-library", async (t) => {
  const { proxy, rpcCalls } = setup(t);
  const commands = promptCommands(proxy);

  assert.equal((await proxy.listStarred())[0].id, "p1");
  assert.deepEqual(await proxy.star({ prompt: { text: "Hello", mentions: [] } }), { id: "p2" });
  assert.deepEqual(await proxy.unstar({ id: "p2" }), { unstarred: true });
  assert.equal(await proxy.markUsed({ id: "p1" }), null);

  const listResult = await commands["prompt-list"].run({
    options: { json: false },
    positionals: {},
  });

  assert.equal(listResult.stdout, "p1  Saved star");

  const searchResult = await commands["prompt-search"].run({
    options: { json: true },
    positionals: { query: ["hello"] },
  });

  assert.equal(searchResult.stdout, '{"prompts":[]}');

  await assert.rejects(
    commands["prompt-unstar"].run({ options: {}, positionals: { id: "missing" } }),
    /Unknown starred prompt/,
  );

  assert.ok(rpcCalls.every((call) => call.pluginId === "omnyo--prompt-library"));
});

test("exposes savedPrompts from skill libraries without dropping existing tables", (t) => {
  const { db, library } = setup(t);
  db.exec(
    "CREATE TABLE starred_prompts (id TEXT PRIMARY KEY, prompt_json TEXT NOT NULL, text TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_used_at INTEGER)",
  );

  library.apply({
    projectId: "project",
    environmentId: null,
    revision: 0,
    operation: {
      kind: "prompt.create",
      title: "Release",
      body: "Review release",
      skillId: "review",
    },
  });

  const saved = library.savedPrompts();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, "Release");
  assert.equal(saved[0].projectId, "project");
  assert.ok(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='starred_prompts'").get(),
  );
});
