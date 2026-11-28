import type { z } from "zod";
import type { runtimeLockSchema, RuntimeManifest } from "../../package-payload.js";

export declare const runtimeMetadata: {
  lock: z.infer<typeof runtimeLockSchema>;
  manifest: RuntimeManifest;
};

export declare const packageArchiveBase64: string;
