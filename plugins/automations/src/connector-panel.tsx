import { useState, useEffect, useRef, useEffectEvent } from "react";
import { useRpc, experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { ConnectorSetupReview } from "./bot-connector-reply.js";
import type { AccessView } from "./bot-access-contract.js";
import type {
  setupContract,
  ConnectorSetup,
} from "./connector-setup-contract.js";

type State =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; setup: ConnectorSetup };

export function ConnectorPanel({
  view,
  refresh,
}: {
  view: AccessView;
  refresh: () => Promise<void>;
}) {
  const rpc = useRpc<typeof setupContract>();
  const nav = experimental_useAppNavigate();
  const [state, set] = useState<State>({ kind: "loading" });
  const token = useRef(0);
  const config = view.request.scope.connector;
  const reviewId = view.connection?.reviewId;
  const { projectId, operationId, revision } = view.request;
  const actions = view.status === "ready" && reviewId;

  async function check(kind: "status" | "enable" | "pause" | "disconnect") {
    if (!reviewId || (kind !== "status" && state.kind !== "ready")) return;

    const command =
      kind !== "status" && state.kind === "ready"
        ? { kind, reviewId, version: state.setup.version }
        : { kind: "status" as const };

    const id = ++token.current;
    set({ kind: "loading" });

    try {
      const setup = await rpc.call("bot_connector_setup", {
        projectId,
        operationId,
        revision,
        command,
      });

      if (id !== token.current) return;

      if (kind === "disconnect") await refresh();
      else set({ kind: "ready", setup });
    } catch {
      if (id === token.current) set({ kind: "failed" });
    }
  }

  const load = useEffectEvent(() => check("status"));

  const invalidate = useEffectEvent(() => {
    token.current++;
  });

  useEffect(() => {
    if (actions) void load();

    return () => invalidate();
  }, [actions, projectId, operationId, revision]);

  if (!config) return null;
  const send = view.request.scope.operation === "slack.replies.send";

  return (
    <section className="space-y-2" aria-label="Connector access">
      <p>
        {config.actors.join(", ")} · {config.events.join(", ")}
      </p>
      {Object.entries(config.details)
        .filter(([, v]) => v)
        .map(([field, v]) => (
          <p key={field}>
            {field} · {v}
          </p>
        ))}
      <p>
        {view.request.scope.operation === "github.events.receive"
          ? "Each addressed comment may start one included, read-only Ask turn for a private draft. Nothing gets posted."
          : send
            ? "Every reply needs your approval for its exact text and audience."
            : "Matching events appear privately. Nothing posts automatically."}
      </p>
      {actions &&
        (state.kind === "loading" ? (
          <p>Checking connection…</p>
        ) : state.kind === "failed" ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => void check("status")}
          >
            Check connection again
          </Button>
        ) : (
          <div className="space-y-2">
            <ConnectorSetupReview
              setup={{
                reviewId: state.setup.version,
                status: state.setup.state === "enabled" ? "ready" : "paused",
                account: view.connection!.accountLabel,
                organization: view.request.scope.organizationId,
                actors: config.actors,
                filters: config.events,
                action: send ? "reviewed replies" : "new events",
                project: projectId,
                scopes: state.setup.permissions,
                output: send
                  ? "reviewed reply"
                  : view.request.scope.operation === "webhook.events.receive"
                    ? "intake only"
                    : "private",
                expiresAt: view.grant?.expiresAt ?? null,
                gapSince:
                  state.setup.state === "paused" ? state.setup.since : null,
                next: null,
              }}
              manage={(action) => check(action)}
              openAccess={refresh}
            />
            {state.setup.state === "enabled" && state.setup.since !== null && (
              <p>
                Enabled {new Date(state.setup.since).toLocaleString()}. Earlier
                events were skipped.
              </p>
            )}
            <Button
              type="button"
              className="max-sm:min-h-11 pointer-coarse:min-h-11"
              variant="ghost"
              onClick={() => void check("status")}
            >
              Refresh
            </Button>
            {state.setup.messages.map((m) => (
              <article key={m.requestId} className="rounded-md border p-3">
                <p>
                  {m.kind} · {m.source} · {m.actor} ·{" "}
                  {new Date(m.at).toLocaleString()}
                </p>
                <p className="whitespace-pre-wrap">{m.subject}</p>
                {m.replyId && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-auto min-h-11 max-w-full whitespace-normal [overflow-wrap:anywhere]"
                    onClick={() =>
                      nav.toPluginPanel("automations", {
                        subPath: "replies/" + m.replyId,
                      })
                    }
                  >
                    Review private draft from {m.actor} · {m.source} ·{" "}
                    {new Date(m.at).toLocaleString()}
                  </Button>
                )}
              </article>
            ))}
          </div>
        ))}
    </section>
  );
}
