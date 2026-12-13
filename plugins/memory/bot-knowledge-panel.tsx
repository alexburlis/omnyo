import { useEffect, useState } from "react";
import {
  experimental_useAppNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type PluginNavPanelProps,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { botMemoryContract, Destination } from "./bot-memory-contract.js";
import { BotKnowledgeWorkspace } from "./bot-knowledge-workspace.js";

export function path({ target }: Destination) {
  return [target.projectId, target.assignmentId, String(target.generation)]
    .map(encodeURIComponent)
    .join("/");
}

const control =
  "min-h-7 h-auto max-w-full whitespace-normal pointer-coarse:min-h-11";

export function BotKnowledgeSettings() {
  const nav = experimental_useAppNavigate();

  return (
    <Button
      type="button"
      variant="outline"
      className={control}
      onClick={() => nav.toPluginPanel("knowledge")}
    >
      Bot knowledge
    </Button>
  );
}

export function BotKnowledgePanel({ subPath }: PluginNavPanelProps) {
  return (
    <section
      aria-label="Bot knowledge"
      className="h-full min-w-0 overflow-y-auto p-4 text-sm"
    >
      <div className="mx-auto max-w-3xl space-y-3 [overflow-wrap:anywhere]">
        <h2 className="text-base font-medium">Bot knowledge</h2>
        <Workspace key={subPath} subPath={subPath} />
      </div>
    </section>
  );
}

type Access = { epoch: number; rows: Destination[] | "unavailable" };

export function useKnowledgeAccess() {
  const rpc = useRpc<typeof botMemoryContract>();
  const [access, setAccess] = useState<Access>();
  const connected = useRealtimeConnectionState() === "connected";
  const [visible, setVisible] = useState(() => !document.hidden);
  const [epoch, setEpoch] = useState(0);
  const refresh = () => setEpoch((v) => v + 1);
  useRealtime("bot-knowledge-changed", refresh);
  useEffect(() => {
    function visibility() {
      setVisible(!document.hidden);
      refresh();
    }

    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", refresh);

    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  const active = connected && visible;
  useEffect(() => {
    if (!active) refresh();
  }, [active]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void rpc.call("botMemoryTargets").then(
      (rows) => {
        if (live) setAccess({ epoch, rows });
      },
      () => {
        if (live) setAccess({ epoch, rows: "unavailable" });
      },
    );

    return () => {
      live = false;
    };
  }, [rpc, active, epoch]);

  const current = active && access?.epoch === epoch;

  return { rpc, current, active, targets: access?.rows, refresh };
}

function Workspace({ subPath }: PluginNavPanelProps) {
  const nav = experimental_useAppNavigate();
  const { current, active, targets, refresh } = useKnowledgeAccess();

  const turn =
    /^([^/]+\/[^/]+\/[1-9]\d*)\/turn\/([a-zA-Z0-9._:-]{1,256})$/u.exec(
      subPath ?? "",
    );

  const destination =
    Array.isArray(targets) &&
    targets.find((d) => path(d) === (turn?.[1] ?? subPath));

  return (
    <>
      {!active ? (
        <p role="status">
          Private knowledge is hidden until you return and reconnect.
        </p>
      ) : !current ? (
        <p role="status">Checking private assignments…</p>
      ) : !targets || targets === "unavailable" ? (
        <>
          <p role="status">
            Private knowledge is unavailable. Check Memory and your assignment
            access.
          </p>
          <Button
            type="button"
            className={control}
            variant="outline"
            onClick={refresh}
          >
            Check again
          </Button>
        </>
      ) : subPath ? (
        <>
          <Button
            type="button"
            className={control}
            variant="link"
            onClick={() => nav.toPluginPanel("knowledge")}
          >
            All assignments
          </Button>
          {!destination && (
            <p role="status">
              This assignment changed or is no longer available. Choose a
              current assignment.
            </p>
          )}
        </>
      ) : targets.length ? (
        <ul className="space-y-2">
          {targets.map((d) => (
            <li key={path(d)}>
              <Button
                type="button"
                variant="outline"
                className={control}
                onClick={() =>
                  nav.toPluginPanel("knowledge", { subPath: path(d) })
                }
              >
                {d.name} · {d.project}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status">No private assignments are available.</p>
      )}
      {destination && (
        <div hidden={!current}>
          <BotKnowledgeWorkspace
            destination={destination}
            active={current}
            turnId={turn?.[2]}
            refresh={refresh}
            openRun={(id) =>
              nav.toPluginPanel("knowledge", {
                subPath: path(destination) + "/turn/" + encodeURIComponent(id),
              })
            }
          />
        </div>
      )}
    </>
  );
}
