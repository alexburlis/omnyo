import { useState } from "react";
import { z } from "zod";
import { useSdk } from "@omnyo/plugin-sdk/app";
import type { Report } from "../contract";
import { number, rate, timestamp } from "./stats-format";

const poolReport = z.object({
  truncated: z.boolean(),
  collectionErrors: z.number(),
  promptCache: z.object({
    comparisons: z.number(),
    drops: z.number(),
    account: z.number(),
    model: z.number(),
    instructions: z.number(),
    tools: z.number(),
  }),
});

type PoolState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "ready"; report: z.infer<typeof poolReport> };

function dropSummary(drops: number, comparisons: number) {
  if (!comparisons) return "No comparable inputs yet.";

  return `${number(drops)} sharp ${drops === 1 ? "drop" : "drops"} in ${number(comparisons)} ${comparisons === 1 ? "comparison" : "comparisons"}.`;
}

function PoolSignals() {
  const sdk = useSdk();
  const [state, setState] = useState<PoolState | null>(null);

  async function load() {
    if (state?.kind === "loading") return;
    setState({ kind: "loading" });

    try {
      const report = await sdk.plugins.callRpc({
        pluginId: "account-pool",
        method: "experimental_telemetry.v1.report",
        input: { accountId: null },
        outputSchema: poolReport,
      });

      setState({ kind: "ready", report });
    } catch {
      setState({ kind: "unavailable" });
    }
  }

  const metrics = state?.kind === "ready" ? state.report.promptCache : null;

  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open) void load();
      }}
    >
      <summary className="cursor-pointer">
        Account Pooler · Global Codex sample · Last 30 days
      </summary>
      {state?.kind === "loading" && <p>Reading local measurements…</p>}
      {state?.kind === "unavailable" && <p>Pool measurements unavailable.</p>}
      {metrics && (
        <p>
          {dropSummary(metrics.drops, metrics.comparisons)}{" "}
          {metrics.drops > 0 &&
            `Changes at the same time included account switches (${metrics.account}), instructions (${metrics.instructions}), tool definitions (${metrics.tools}) and models (${metrics.model}).`}
        </p>
      )}
      {state?.kind === "ready" && (state.report.truncated || state.report.collectionErrors > 0) && (
        <p>Partial pool coverage.</p>
      )}
    </details>
  );
}

export function PromptCache({ report }: { report: Report }) {
  const cache = report.promptCache;

  if (!cache) return null;
  const input = cache.providers.reduce((sum, row) => sum + row.input, 0);
  const read = cache.providers.reduce((sum, row) => sum + row.read, 0);

  return (
    <details className="stats-surface px-4 py-3 text-xs" data-testid="stats-prompt-cache">
      <summary className="cursor-pointer font-medium">
        Prompt cache · {input ? `${rate((100 * read) / input)}% reused` : "No measured input"}
      </summary>
      <div className="mt-2 grid gap-2 text-muted-foreground">
        {cache.providers.map((row) => (
          <div key={row.provider}>
            <strong className="text-foreground">
              {row.provider} · {rate((100 * row.read) / row.input)}%
            </strong>{" "}
            · {number(row.read)} of {number(row.input)} input tokens reused across{" "}
            {number(row.samples)} usage {row.samples === 1 ? "update" : "updates"}.
            <p>
              {dropSummary(row.drops, row.comparisons)}{" "}
              {row.drops > 0 &&
                `${row.compacted} after compaction, ${row.modelChanged} with a model change, ${row.pastTtl} after the reported cache lifetime.`}
            </p>
          </div>
        ))}
        <p>
          Main turns since {timestamp(cache.from)} with reported usage. A sharp drop starts at 80%
          reuse or higher and falls at least 40 percentage points. Both inputs must have at least
          4,096 tokens. Signals can overlap and don’t prove a cause.
        </p>
        {report.health.accounts.length > 0 && <PoolSignals />}
      </div>
    </details>
  );
}
