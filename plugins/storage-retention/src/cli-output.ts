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

    if (Buffer.byteLength(stdout) > PLUGIN_CLI_OUTPUT_MAX_BYTES)
      throw new Error(
        `Output exceeds the ${PLUGIN_CLI_OUTPUT_MAX_BYTES}-byte CLI limit. Use --summary or --limit/--offset to paginate.`,
      );

    return { exitCode: 0, stdout };
  } catch (error) {
    return {
      exitCode: 1,
      stderr: (error instanceof Error ? error.message : String(error)) + "\n",
    };
  }
}
