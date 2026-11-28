import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import {
  COMMITTED_RECORDINGS_ROOT,
  runFirstPartyRecordedConformance,
} from "@omnyo/provider-bridge-protocol/testing";

it.skipIf(!existsSync(COMMITTED_RECORDINGS_ROOT))(
  "reproduces every recorded pi matrix cell through the provider-pi bridge",
  async () => {
    const run = await runFirstPartyRecordedConformance({
      servesProvider: (providerId) => providerId === "pi",
      label: "pi",
    });

    expect(run.cells).toEqual([
      "fork",
      "resume",
      "steer",
      "stop-interrupt",
      "turn-tools",
      "user-question",
    ]);
    console.info(run.report);
    expect(run.failures).toEqual([]);
  },
  240_000,
);
