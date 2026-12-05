import { defineRpcContract, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";

import { registerGuardedRpc } from "./access";
import { SERVER_RPC_ACCESS } from "./access/rules";
import { createStore, registerTasksApi } from "./api";
import { registerAttachments } from "./attachments";
import { registerTasksCli } from "./cli";
import { registerDelegation } from "./delegate";
import { registerLifecycle } from "./lifecycle";
import { registerMentions } from "./mentions";
import { createWorkServer, type WorkDeps } from "./work/server";

const TASKS_PLUGIN_NAME = "Tasks";

export const TASKS_PLUGIN_VERSION = "0.1.2";

const tasksRpcContract = defineRpcContract({
  ping: {
    input: z.null(),
    output: z.object({ ok: z.literal(true), version: z.string() }),
  },
});

function statusPayload() {
  return { name: TASKS_PLUGIN_NAME, version: TASKS_PLUGIN_VERSION };
}

export default async function plugin(api: PluginApi, workDeps?: WorkDeps) {
  api.log.info(`${TASKS_PLUGIN_NAME} ${TASKS_PLUGIN_VERSION} loaded`);

  const store = createStore(api);
  const work = createWorkServer(api, store, workDeps);
  registerTasksApi(api, store, work);
  registerAttachments(api, store.tasks);
  registerTasksCli(api, store, statusPayload());
  registerDelegation(api, store);
  registerMentions(api, store);
  work.register();
  await registerLifecycle(api, store, work.reconcile);

  registerGuardedRpc(api, tasksRpcContract, SERVER_RPC_ACCESS, {
    ping(): { ok: true; version: string } {
      return { ok: true, version: TASKS_PLUGIN_VERSION };
    },
  });
}
