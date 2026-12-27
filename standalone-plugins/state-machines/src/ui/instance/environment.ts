import type { InstanceView } from "../data/contract.js";

export function resolveInstanceEnvironmentId(instance: InstanceView): string | null {
  const fromStep = instance.steps[0]?.environmentId;

  if (fromStep) return fromStep;

  for (const state of instance.definition.states) {
    if ((state.kind === "agent" || state.kind === "command") && state.action.environmentId) {
      return state.action.environmentId;
    }
  }

  return null;
}
