import { dispatchOnlineRpcCommand } from "../../src/command-dispatch.js";
import type { CommandOf } from "../../src/command-dispatch-support.js";
import { RuntimeManager } from "../../src/runtime-manager.js";
import { makeDispatchOptions } from "./dispatch-helpers.js";

const options = makeDispatchOptions({ runtimeManager: new RuntimeManager() });

export function dispatch(command: CommandOf<"host.content_search_v1">) {
  return dispatchOnlineRpcCommand<"host.content_search_v1">(command, options);
}
