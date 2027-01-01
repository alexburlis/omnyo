// INVARIANT: Source plugins only need the SDK forwarders. Bundled plugins require the full runtime, including the eager diff renderer.
export * from "../../../../packages/plugin-sdk/src/app";

import * as react from "react";
import { pluginSdkAppImplementation } from "@/lib/plugin-sdk-app-impl";

const host = globalThis as typeof globalThis & {
  __omnyoPluginRuntime?: {
    react: typeof react;
    pluginSdkApp: typeof pluginSdkAppImplementation;
  };
};

host.__omnyoPluginRuntime ??= {
  react,
  pluginSdkApp: pluginSdkAppImplementation,
};
