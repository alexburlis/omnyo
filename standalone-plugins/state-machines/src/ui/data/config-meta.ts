import { GITHUB_AUTO_SOLVE_CONFIG_META } from "../../../templates/github-auto-solve.js";
import { SENTRY_AUTO_SOLVE_CONFIG_META } from "../../../templates/sentry-auto-solve.js";

export const CONFIG_META_MAP: ReadonlyMap<
  string,
  { label: string; hint: string; options?: Record<string, string> }
> = new Map(
  Object.entries({
    ...GITHUB_AUTO_SOLVE_CONFIG_META,
    ...SENTRY_AUTO_SOLVE_CONFIG_META,
  }),
);
