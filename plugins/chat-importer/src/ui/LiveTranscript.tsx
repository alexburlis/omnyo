import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  experimental_useAppNavigate,
  useRpc,
  type PluginRpcResult,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-row";
import { type chatImportRpc } from "../contract.js";
import type { NativeHistoryItem } from "../host-contract.js";
import { projectLabel, PROVIDER_LABELS } from "../service.js";
import type { Row } from "./ExternalChats.js";

type Transcript = PluginRpcResult<typeof chatImportRpc.readLive>;

type ReadState =
  | { status: "loading" }
  | { status: "ready"; data: Transcript }
  | { status: "error"; message: string };

type ImportState =
  | { status: "idle" | "importing" }
  | { status: "failed"; message: string };

function Activity({ item }: { item: NativeHistoryItem }) {
  switch (item.type) {
    case "agentMessage":
      return <p className="whitespace-pre-wrap">{item.text}</p>;
    case "commandExecution":
      return (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Command · {item.command}</summary>
          <pre className="whitespace-pre-wrap">{item.output}</pre>
        </details>
      );
    case "fileChange":
      return (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            Files · {item.changes.map((change) => change.path).join(", ")}
          </summary>
          <pre className="whitespace-pre-wrap">
            {item.changes.map((change) => change.diff).join("\n")}
          </pre>
        </details>
      );
    case "toolCall":
      return (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Tool · {item.tool}</summary>
          <pre className="whitespace-pre-wrap">
            {[item.arguments, item.result, item.error]
              .filter(Boolean)
              .join("\n")}
          </pre>
        </details>
      );
  }
}

function useLiveTranscript(chat: Row) {
  const rpc = useRpc<typeof chatImportRpc>();

  const {
    hostId,
    providerId,
    sourcePath,
    sourceProviderThreadId,
    sizeBytes,
    lastMessageAt,
  } = chat;

  const [state, setState] = useState<ReadState>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  const refresh = useRef<() => void>(() => undefined);

  useEffect(() => {
    let phase: "idle" | "reading" | "queued" | "disposed" = "idle";

    function request() {
      if (phase === "disposed") return;

      if (phase !== "idle") {
        phase = "queued";

        return;
      }

      phase = "reading";
      void rpc
        .call("readLive", {
          hostId,
          providerId,
          sourcePath,
          sourceProviderThreadId,
        })
        .then(
          (data) => {
            if (phase !== "disposed") setState({ status: "ready", data });
          },
          (error) => {
            if (phase !== "disposed")
              setState({
                status: "error",
                message: error instanceof Error ? error.message : String(error),
              });
          },
        )
        .finally(() => {
          if (phase === "disposed") return;
          const queued = phase === "queued";
          phase = "idle";

          if (queued) request();
        });
    }

    refresh.current = request;

    return () => {
      phase = "disposed";
    };
  }, [rpc, hostId, providerId, sourcePath, sourceProviderThreadId]);

  useEffect(() => {
    refresh.current();
  }, [
    rpc,
    hostId,
    providerId,
    sourcePath,
    sourceProviderThreadId,
    sizeBytes,
    lastMessageAt,
    retry,
  ]);

  return { state, retry: () => setRetry((n) => n + 1) };
}

export function LiveTranscript({
  chat,
  onImport,
}: {
  chat: Row;
  onImport: () => void;
}) {
  const navigate = experimental_useAppNavigate();
  const rpc = useRpc<typeof chatImportRpc>();
  const { state, retry } = useLiveTranscript(chat);
  const [action, setAction] = useState<ImportState>({ status: "idle" });
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (log.current && follow.current)
      log.current.scrollTop = log.current.scrollHeight;
  }, [state]);

  async function importChat() {
    const { hostId, providerId, sourcePath, sourceProviderThreadId, project } =
      chat;

    setAction({ status: "importing" });

    try {
      const result = await rpc.call("importChat", {
        hostId,
        providerId,
        sourcePath,
        sourceProviderThreadId,
        project,
      });

      if (result.status === "failed" || !result.threadId)
        throw new Error(result.message ?? "Couldn’t import this chat.");
      onImport();
      navigate.toThread(result.threadId, { experimental_userInitiated: true });
    } catch (error) {
      setAction({
        status: "failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-medium">{chat.title}</h2>
          <p className="text-xs text-muted-foreground">
            {[
              PROVIDER_LABELS[chat.providerId],
              chat.machine,
              projectLabel(chat.project),
            ].join(" · ")}
          </p>
        </div>
        <Button
          size="sm"
          disabled={state.status !== "ready" || action.status === "importing"}
          onClick={importChat}
        >
          {action.status === "importing" ? "Importing…" : "Import and open"}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <StatusBadge tone="neutral">External CLI</StatusBadge>
        Read-only. Import saves a copy. Your first reply starts a separate
        session.
      </div>
      {action.status === "failed" ? (
        <p role="alert" className="text-destructive-text">
          {action.message}
        </p>
      ) : null}
      {state.status === "loading" ? <p>Loading messages…</p> : null}
      {state.status === "error" ? (
        <p role="alert">
          {state.message}{" "}
          <Button size="xs" variant="soft" onClick={retry}>
            Retry
          </Button>
        </p>
      ) : null}
      {state.status === "ready" ? (
        <div
          ref={log}
          onScroll={(event) => {
            const el = event.currentTarget;
            follow.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
          className="min-h-0 flex-1 space-y-5 overflow-y-auto py-3 pr-2 text-sm leading-relaxed"
        >
          {state.data.omittedTurns || state.data.skippedLines ? (
            <p role="status" className="text-xs text-muted-foreground">
              Partial history · {state.data.omittedTurns} earlier turns omitted
              · {state.data.skippedLines} unreadable lines
            </p>
          ) : null}
          {!state.data.turns.length ? <p>Waiting for messages…</p> : null}
          {state.data.turns.map((turn, index) => (
            <div className="space-y-3" key={`${turn.startedAt}-${index}`}>
              <p className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap rounded-xl bg-state-hover px-3 py-2">
                {turn.userText}
              </p>
              {turn.items.map((item) => (
                <Activity item={item} key={item.id} />
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
