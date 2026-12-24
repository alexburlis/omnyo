import type { FeatureFlags } from "@omnyo/domain";
import {
  readEnvVarWithDefault,
  resolveEnvLoader,
  type EnvLoaderArgs,
} from "./env.js";
import {
  OMNYO_FF_EXPLICIT_WAITS_ENV,
  DEFAULT_OMNYO_FF_EXPLICIT_WAITS,
  OMNYO_FF_PLACEHOLDER_ENV,
  OMNYO_FF_TIMELINE_WINDOW_EVENT_BUDGET_ENV,
  DEFAULT_OMNYO_FF_PLACEHOLDER,
  DEFAULT_OMNYO_FF_TIMELINE_WINDOW_EVENT_BUDGET,
} from "./env-vars.js";

type LoadFeatureFlagsArgs = EnvLoaderArgs;

export function loadFeatureFlags(
  args: LoadFeatureFlagsArgs = {},
): FeatureFlags {
  const loader = resolveEnvLoader(args);

  return {
    explicitWaits: readEnvVarWithDefault({
      context: loader.context,
      defaultValue: DEFAULT_OMNYO_FF_EXPLICIT_WAITS,
      definition: OMNYO_FF_EXPLICIT_WAITS_ENV,
      env: loader.env,
    }),
    placeholder: readEnvVarWithDefault({
      context: loader.context,
      defaultValue: DEFAULT_OMNYO_FF_PLACEHOLDER,
      definition: OMNYO_FF_PLACEHOLDER_ENV,
      env: loader.env,
    }),
    timelineWindowEventBudget: readEnvVarWithDefault({
      context: loader.context,
      defaultValue: DEFAULT_OMNYO_FF_TIMELINE_WINDOW_EVENT_BUDGET,
      definition: OMNYO_FF_TIMELINE_WINDOW_EVENT_BUDGET_ENV,
      env: loader.env,
    }),
  };
}
