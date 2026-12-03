/**
 * Ladle's `@omnyo/plugin-sdk/app`: the real SDK facade plus the runtime the
 * app installs before loading plugin bundles. Re-exporting the facade keeps
 * every SDK export available to stories without a hand-maintained list.
 */
export * from "../../../packages/plugin-sdk/src/app";

import { installPluginRuntime } from "../src/lib/plugin-frontend";

installPluginRuntime();
