import type { z } from "zod";
import type { runtimeLockSchema } from "../../package-payload.js";

export declare const runtimeInfo: {
  lock: z.infer<typeof runtimeLockSchema>;
  qualifiedPlatforms: ReadonlyArray<{ platform: string; arch: string }>;
};
