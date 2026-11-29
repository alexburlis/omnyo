import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  consolidatedPluginOwner,
  isOmnyoConsolidationSource,
  needsPromptLibraryAdoption,
  stageLegacyPromptLibrary,
} from "../../../src/services/plugins/plugin-consolidations.js";

it.each([
  ["needs-you", "ask-user-question", "0.1.0", "0.2.0", undefined],
  ["inline-vis", "inline-ui", "0.3.17", "0.4.0", "0.5.0"],
  ["omnyo--prompt-library", "skill-discovery", "0.5.0", "0.6.0", "0.7.0"],
])(
  "exposes %s until %s has a compatible merged version",
  (legacy, owner, oldVersion, newVersion, splitVersion) => {
    expect(consolidatedPluginOwner(legacy, () => undefined)).toBeUndefined();
    expect(consolidatedPluginOwner(legacy, () => oldVersion)).toBeUndefined();
    expect(
      consolidatedPluginOwner(legacy, (id) =>
        id === owner ? newVersion : undefined,
      ),
    ).toBe(owner);

    if (splitVersion !== undefined) {
      expect(
        consolidatedPluginOwner(legacy, (id) =>
          id === owner ? splitVersion : undefined,
        ),
      ).toBeUndefined();
    }

    expect(
      consolidatedPluginOwner("unrelated", () => newVersion),
    ).toBeUndefined();
  },
);

it.each([
  "https://github.com/alexburlis/omnyo-plugins/tree/HEAD/inline-ui",
  "https://github.com/alexburlis/omnyo/tree/HEAD/standalone-plugins/inline-ui",
])("treats a local inline-ui checkout from %s as Omnyo's own", (url) => {
  expect(isOmnyoConsolidationSource("inline-ui", "path:/p", url)).toBe(true);
  expect(
    isOmnyoConsolidationSource(
      "inline-ui",
      "path:/p",
      "https://github.com/example/fork/tree/HEAD/inline-ui",
    ),
  ).toBe(false);
});

it("recovers corrected legacy favorites on retry without duplicates or source mutation", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "omnyo-prompt-consolidation-"));
  const sourceDir = join(dataDir, "plugins", "omnyo--prompt-library");
  const target = new Database(":memory:");

  try {
    stageLegacyPromptLibrary(dataDir, target);
    expect(
      target
        .prepare("SELECT imported_count FROM prompt_library_legacy_sources")
        .get(),
    ).toEqual({
      imported_count: 0,
    });
    await mkdir(sourceDir, { recursive: true });
    const source = new Database(join(sourceDir, "data.db"));

    try {
      source.exec(`CREATE TABLE starred_prompts (
        id TEXT PRIMARY KEY, prompt_json TEXT NOT NULL, created_at INTEGER NOT NULL,
        last_used_at INTEGER
      )`);
      const prompt = JSON.stringify({ text: "Keep this prompt", mentions: [] });
      source
        .prepare("INSERT INTO starred_prompts VALUES (?, ?, ?, ?)")
        .run("prompt_first", "{", 9, 12);
      stageLegacyPromptLibrary(dataDir, target);
      source
        .prepare("UPDATE starred_prompts SET prompt_json = ? WHERE id = ?")
        .run(prompt, "prompt_first");
      stageLegacyPromptLibrary(dataDir, target);
      stageLegacyPromptLibrary(dataDir, target);
      expect(
        target.prepare("SELECT * FROM prompt_library_legacy_prompts").all(),
      ).toEqual([
        {
          source_id: "omnyo--prompt-library",
          prompt_id: "prompt_first",
          prompt_json: prompt,
          created_at: 9,
          last_used_at: 12,
        },
      ]);
      expect(source.prepare("SELECT * FROM starred_prompts").all()).toEqual([
        {
          id: "prompt_first",
          prompt_json: prompt,
          created_at: 9,
          last_used_at: 12,
        },
      ]);
    } finally {
      source.close();
    }
  } finally {
    target.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("stages starred prompts in reverse from skill-discovery into omnyo--prompt-library", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "omnyo-prompt-reverse-"));
  const skillsDir = join(dataDir, "plugins", "skill-discovery");
  const promptDir = join(dataDir, "plugins", "omnyo--prompt-library");
  await mkdir(skillsDir, { recursive: true });
  await mkdir(promptDir, { recursive: true });
  const source = new Database(join(skillsDir, "data.db"));
  const target = new Database(join(promptDir, "data.db"));

  try {
    expect(needsPromptLibraryAdoption("skill-discovery", "0.6.0")).toBe(true);
    expect(needsPromptLibraryAdoption("skill-discovery", "0.7.0")).toBe(false);
    expect(needsPromptLibraryAdoption("omnyo--prompt-library", "0.1.0")).toBe(
      true,
    );

    source.exec(`CREATE TABLE starred_prompts (
      id TEXT PRIMARY KEY, prompt_json TEXT NOT NULL, created_at INTEGER NOT NULL,
      last_used_at INTEGER
    )`);
    const prompt = JSON.stringify({ text: "Reverse prompt", mentions: [] });
    source
      .prepare("INSERT INTO starred_prompts VALUES (?, ?, ?, ?)")
      .run("skill_star_1", prompt, 10, 20);

    stageLegacyPromptLibrary(dataDir, target);
    stageLegacyPromptLibrary(dataDir, target);

    expect(
      target.prepare("SELECT * FROM prompt_library_legacy_prompts").all(),
    ).toEqual([
      {
        source_id: "skill-discovery",
        prompt_id: "skill_star_1",
        prompt_json: prompt,
        created_at: 10,
        last_used_at: 20,
      },
    ]);
    expect(
      target.prepare("SELECT * FROM prompt_library_legacy_sources").all(),
    ).toEqual([{ source_id: "skill-discovery", imported_count: 1 }]);
  } finally {
    source.close();
    target.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

describe("consolidation semver boundaries", () => {
  it.each([
    ["0.4.0", true],
    ["0.4.9", true],
    ["0.4.99", true],
    ["0.5.0", false],
    ["0.5.1", false],
    ["1.0.0", false],
    ["0.3.9", false],
    [undefined, false],
  ])("inline-ui adoption for version %j is %s", (version, expected) => {
    expect(needsPromptLibraryAdoption("inline-ui", version)).toBe(false);
    expect(
      consolidatedPluginOwner("inline-vis", (id) =>
        id === "inline-ui" ? version : undefined,
      ),
    ).toBe(expected ? "inline-ui" : undefined);
  });

  it.each([
    ["0.6.0", true],
    ["0.6.5", true],
    ["0.6.99", true],
    ["0.7.0", false],
    ["0.7.1", false],
    ["1.0.0", false],
    ["0.5.9", false],
    [undefined, false],
  ])(
    "skill-discovery prompt-library adoption for version %j is %s",
    (version, expected) => {
      expect(
        consolidatedPluginOwner("omnyo--prompt-library", (id) =>
          id === "skill-discovery" ? version : undefined,
        ),
      ).toBe(expected ? "skill-discovery" : undefined);
      expect(needsPromptLibraryAdoption("skill-discovery", version)).toBe(
        expected,
      );
    },
  );
});
