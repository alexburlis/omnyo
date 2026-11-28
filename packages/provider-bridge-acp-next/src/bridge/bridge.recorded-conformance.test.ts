import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import {
  COMMITTED_RECORDINGS_ROOT,
  runFirstPartyRecordedConformance,
} from "@omnyo/provider-bridge-protocol/testing";

it.skipIf(!existsSync(COMMITTED_RECORDINGS_ROOT))(
  "reproduces every recorded matrix cell",
  async () => {
    const run = await runFirstPartyRecordedConformance({
      servesProvider: (providerId) => providerId.startsWith("acp-"),
      label: "acp-next",
    });

    expect(run.cells.length).toBeGreaterThan(0);
    console.info(run.report);
    expect(run.failures).toEqual([]);
  },
  240_000,
);
