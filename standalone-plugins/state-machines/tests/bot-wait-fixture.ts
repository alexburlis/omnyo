import { registerBotWait, waitDecision } from "../src/bot-wait.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { onTestFinished } from "vitest";
import { publish, setup } from "./runtime-fixtures.js";
import { createStateMachineService } from "../src/service.js";
import { eventFixture } from "../../../plugins/automations/src/bot-event-fixture.js";

export const caller = { experimental_caller: { kind: "plugin", pluginId: "automations" } } as const;

function attachMachine(service: ReturnType<typeof createStateMachineService>) {
  const plugin = createFakePluginHost({ pluginId: "state-machines" });
  onTestFinished(() => plugin.harness.lifecycle.dispose());
  registerBotWait(plugin.api, service);

  return plugin.harness.behavior;
}

export async function machineEventFixture() {
  const dir = mkdtempSync(join(tmpdir(), "machine-waits-"));
  const machines = join(dir, "machines.db");
  let sm = new Database(machines);
  onTestFinished(() => {
    sm.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const host = setup(sm);
  const machine = host.service;
  let intake = attachMachine(machine);

  const { instance, version } = await publish(host, undefined, {
    kind: "thread",
    threadId: "private-home",
  });

  const sub = machine
    .eventCatalog({ instanceId: instance.instanceId })
    .find((s) => s.eventType === "check.requested")!;

  const deadline = host.time() + 10;

  const binding = {
    instanceId: instance.instanceId,
    versionId: version.versionId,
    threadId: "private-home",
    entryId: instance.entryId,
    subscriptionId: sub.subscriptionId,
    epoch: sub.epoch,
    eventType: sub.eventType,
    deadline,
  };

  const events = eventFixture({
    binding,
    time: host.time,
    advance: host.advance,
    transition: (binding, event) =>
      intake.callRpcParsed("sm_bot_wait", { binding, event }, { ...caller, schema: waitDecision }),
    restart() {
      sm.close();
      sm = new Database(machines);
      intake = attachMachine(
        createStateMachineService({
          database: sm,
          adapter: host.adapter,
          clock: host.time,
        }),
      );
    },
  });

  return Object.assign(events, {
    deadline,
    adapter: host.adapter,
    intake,
    decisions: () => sm.prepare("SELECT document FROM sm_bot_waits").all(),
  });
}
