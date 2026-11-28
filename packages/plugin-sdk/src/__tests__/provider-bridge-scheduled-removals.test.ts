import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import * as providerBridgeSdk from "../provider-bridge.js";

const DOC_URL = new URL("../../../../docs/api_to_audit.md", import.meta.url);

const DECLARATIONS_URL = new URL(
  "../../bundled-types/omnyo-plugin-sdk-provider-bridge.d.ts",
  import.meta.url,
);

function scheduledRemovalNames(doc: string): string[] {
  const start = doc.indexOf("## Scheduled removals (next major)");
  expect(start, "the scheduled-removals section").toBeGreaterThan(-1);
  const rest = doc.slice(start + 1);
  const end = rest.search(/^## /mu);
  const section = end === -1 ? rest : rest.slice(0, end);

  return Array.from(
    section.matchAll(/^- `([A-Za-z0-9_]+)`/gmu),
    (match) => match[1],
  );
}

function exportedNames(
  declarations: string,
  kind: "type" | "value",
): Set<string> {
  const prefix = kind === "type" ? "export type" : "export";
  const names = new Set<string>();

  for (const match of declarations.matchAll(
    new RegExp(`^${prefix} \\{ ([^}]+) \\};$`, "gmu"),
  )) {
    for (const entry of match[1].split(", ")) {
      const alias = entry.split(" as ");
      names.add(alias[alias.length - 1]);
    }
  }

  return names;
}

const RETIRED_MOVED_EXPORTS = new Set([
  "hostDaemonAcpLaunchSpecSchema",
  "normalizeHostDaemonAcpLaunchSpec",
  "claudeTaskToolNameSchema",
  "claudeTaskToolOutputSchema",
  "HostDaemonAcpLaunchSpec",
  "ClaudeTaskToolOutput",
]);

describe("scheduled removals on @omnyo/plugin-sdk/provider-bridge", () => {
  it("removes retired moved aliases while keeping remaining domain re-exports aligned", async () => {
    const [doc, declarations] = await Promise.all([
      readFile(DOC_URL, "utf8"),
      readFile(DECLARATIONS_URL, "utf8"),
    ]);

    const scheduled = scheduledRemovalNames(doc);
    expect(scheduled.length).toBeGreaterThan(0);

    const typeExports = exportedNames(declarations, "type");
    const valueExports = exportedNames(declarations, "value");
    const facade: Record<string, unknown> = providerBridgeSdk;

    for (const name of scheduled) {
      if (RETIRED_MOVED_EXPORTS.has(name)) {
        expect(typeExports.has(name), `${name} is not a declared type`).toBe(
          false,
        );
        expect(valueExports.has(name), `${name} is not a declared value`).toBe(
          false,
        );
        expect(facade[name], `${name} is removed from runtime`).toBeUndefined();
        continue;
      }

      const isType = typeExports.has(name);
      expect(
        isType || valueExports.has(name),
        `${name} is declared by the published bundle`,
      ).toBe(true);

      if (!isType) {
        expect(facade[name], `${name} is a runtime export`).toBeDefined();
      }
    }
  });
});
