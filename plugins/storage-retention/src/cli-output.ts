import {
  PLUGIN_CLI_OUTPUT_MAX_BYTES,
  type PluginCliResult,
} from "@omnyo/plugin-sdk";

export async function output(
  work: () => Promise<unknown>,
): Promise<PluginCliResult> {
  try {
    const value = await work();
    const formatted = JSON.stringify(value, null, 2) + "\n";

    const stdout =
      Buffer.byteLength(formatted) <= PLUGIN_CLI_OUTPUT_MAX_BYTES
        ? formatted
        : JSON.stringify(value) + "\n";

    return { exitCode: 0, stdout };
  } catch (error) {
    return {
      exitCode: 1,
      stderr: (error instanceof Error ? error.message : String(error)) + "\n",
    };
  }
}
