import { useEffect, useRef, useState } from "react";
import { experimental_useAppNavigate, useRpc, type PluginRpcResult } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import type { githubRpcContract } from "../server.js";

type Status = PluginRpcResult<(typeof githubRpcContract)["githubLaunchStatus"]>;

export function LaunchStatus({
  repo,
  number,
  head,
}: {
  repo: string;
  number: number;
  head: string;
}) {
  const rpc = useRpc<typeof githubRpcContract>();
  const navigate = experimental_useAppNavigate();
  const [status, setStatus] = useState<Status | "unavailable">(null);
  const [opening, setOpening] = useState(false);
  const request = useRef<symbol | null>(null);
  useEffect(() => {
    let active = true;
    setOpening(false);
    setStatus(null);
    rpc.call("githubLaunchStatus", { repo, number, head }).then(
      (value) => {
        if (active) setStatus(value);
      },
      () => {
        if (active) setStatus("unavailable");
      },
    );

    return () => {
      active = false;
      request.current = null;
    };
  }, [rpc, repo, number, head]);

  if (status === null) return null;

  if (status === "unavailable")
    return (
      <p role="status" className="text-xs">
        Couldn’t check for existing work. Refresh the pull request.
      </p>
    );

  if (status.kind === "busy")
    return (
      <p role="status" className="text-xs">
        Work is already in progress.
      </p>
    );

  const owner = { auto: "Auto Solve", automations: "Private investigation", tasks: "Work" }[
    status.source
  ];

  const purpose = status.purpose === "diagnose" ? "Investigation only" : "Fix";

  return (
    <section className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
      <div className="min-w-0 [overflow-wrap:anywhere]" role="status">
        <strong>
          {owner} · {purpose} · {status.state === "stopping" ? "Stopping" : "Running"}
        </strong>
        <p>
          One worker owns commit <code>{status.head.slice(0, 12)}</code>. No second request was
          queued.
        </p>
      </div>
      <Button
        size="sm"
        variant="outline"
        className="h-auto min-h-7 max-w-full whitespace-normal text-xs max-sm:min-h-11 pointer-coarse:min-h-11"
        aria-label={`Follow current run for ${repo} #${number}`}
        aria-busy={opening}
        disabled={opening}
        onClick={async () => {
          if (request.current !== null) return;
          const check = Symbol();
          request.current = check;
          setOpening(true);

          try {
            const current = await rpc.call("githubLaunchStatus", { repo, number, head });

            if (request.current !== check) return;
            setStatus(current);

            if (current?.kind === "follow" && current.threadId === status.threadId)
              navigate.toThread(current.threadId);
          } catch {
            if (request.current === check) setStatus("unavailable");
          } finally {
            if (request.current === check) {
              request.current = null;
              setOpening(false);
            }
          }
        }}
      >
        {opening ? "Checking run…" : "Follow current run"}
      </Button>
    </section>
  );
}
