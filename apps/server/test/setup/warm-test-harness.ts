import { beforeAll } from "vitest";
import { warmTestHarness } from "../helpers/test-harness-warmup.js";

if (process.env.OMNYO_VITEST_ISOLATED !== "1") {
  beforeAll(
    warmTestHarness,
    process.env.OMNYO_PERFORMANCE_SUITE === "1" ||
      process.env.OMNYO_FRONTEND_MEASUREMENT_OUTPUT
      ? 120_000
      : undefined,
  );
}
