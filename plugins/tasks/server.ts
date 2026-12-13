import { defineRpcContract, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";

import { registerWorkEvidence } from "./access/bot-evidence";
import { registerGuardedRpc } from "./access";
import { SERVER_RPC_ACCESS } from "./access/rules";
import { createStore, registerTasksApi } from "./api";
import { registerAttachments } from "./attachments";
import { registerTasksCli } from "./cli";
import { registerDelegation } from "./delegate";
import { registerPublication } from "./work/publication";
import { registerLifecycle } from "./lifecycle";
import { registerMentions } from "./mentions";
import {
  createWorkServer,
  defaultWorkDeps,
  type WorkDeps,
} from "./work/server";
import { registerWorkTools } from "./work/tools";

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

  const deps = workDeps ?? defaultWorkDeps();
  const store = createStore(api, { now: deps.now });
  const work = createWorkServer(api, store, deps);
  registerTasksApi(api, store, work);
  registerPublication(
    api,
    store,
    api.experimental_botSources?.workPublication,
    registerWorkEvidence(api, store),
  );
  registerAttachments(api, store.tasks);
  registerTasksCli(api, store, statusPayload());
  registerDelegation(api, store);
  registerMentions(api, store);
  work.register();
  registerWorkTools(api, store, { now: deps.now, work });
  await registerLifecycle(api, store, work.reconcile);

  registerGuardedRpc(api, tasksRpcContract, SERVER_RPC_ACCESS, {
    ping(): { ok: true; version: string } {
      return { ok: true, version: TASKS_PLUGIN_VERSION };
    },
  });
}
