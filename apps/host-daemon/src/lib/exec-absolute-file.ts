import {
  execFile,
  type ExecFileOptionsWithStringEncoding,
} from "node:child_process";
import { promisify } from "node:util";
import { resolveWorkloadQosLaunchForAbsolutePath } from "@omnyo/process-utils";

const execFileAsync = promisify(execFile);

export function execAbsoluteFileWithQos(
  command: string,
  args: readonly string[],
  options?: Pick<
    ExecFileOptionsWithStringEncoding,
    "cwd" | "env" | "encoding" | "maxBuffer" | "timeout"
  >,
) {
  const launch = resolveWorkloadQosLaunchForAbsolutePath({ command, args });

  return options === undefined
    ? execFileAsync(launch.command, launch.args)
    : execFileAsync(launch.command, launch.args, options);
}
