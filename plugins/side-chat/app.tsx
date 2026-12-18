import { useCallback, useId, useState, useEffect, useRef } from "react";
import type { sideChatRpcContract } from "./server.js";
import type { z } from "zod";
import type { selectionSchema } from "./selection.js";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyStateBlock } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import {
  definePluginApp,
  Markdown,
  ThreadChat,
  useSdk,
  useRpc,
  type PluginMessageActionContext,
  type PluginThreadPanelActionContext,
  type PluginThreadPanelProps,
  type ThreadChatMessageAction,
} from "@omnyo/plugin-sdk/app";

const PANEL_ACTION_ID = "side-chat";

const PANEL_TAB_TITLE = "Side chat";

let mountedPluginId: string | null = null;

type SideChatPanelParams = {
  threadId: string;
  sourceThreadId: string;
  sourceMessageText: string;
  sourceSeqEnd: number | null;
};

export function parsePanelParams(value: unknown): SideChatPanelParams | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;

  if (
    typeof record.threadId !== "string" ||
    record.threadId.length === 0 ||
    typeof record.sourceThreadId !== "string" ||
    record.sourceThreadId.length === 0
  ) {
    return null;
  }

  return {
    threadId: record.threadId,
    sourceThreadId: record.sourceThreadId,
    sourceMessageText:
      typeof record.sourceMessageText === "string"
        ? record.sourceMessageText
        : "",
    sourceSeqEnd:
      typeof record.sourceSeqEnd === "number" ? record.sourceSeqEnd : null,
  };
}

async function callBackendRpc(
  method: string,
  input: unknown,
): Promise<unknown> {
  if (mountedPluginId === null) {
    throw new Error("Side chat plugin is not mounted.");
  }

  const response = await fetch(
    `/api/v1/plugins/${encodeURIComponent(mountedPluginId)}/rpc/${encodeURIComponent(method)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input ?? null),
    },
  );

  const body = (await response.json().catch(() => null)) as {
    ok?: unknown;
    result?: unknown;
    error?: unknown;
  } | null;

  if (!response.ok || body?.ok !== true) {
    const structuredMessage =
      typeof body?.error === "object" &&
      body.error !== null &&
      typeof (body.error as { message?: unknown }).message === "string"
        ? String((body.error as { message: string }).message)
        : null;

    throw new Error(
      structuredMessage ?? `rpc "${method}" failed (HTTP ${response.status})`,
    );
  }

  return body.result;
}

function createdThreadId(result: unknown): string {
  if (
    typeof result === "object" &&
    result !== null &&
    typeof (result as { threadId?: unknown }).threadId === "string"
  ) {
    return (result as { threadId: string }).threadId;
  }

  throw new Error("Plugin returned an unexpected createSideChat response.");
}

interface OpenSideChatArgs {
  sourceThreadId: string;
  anchorText: string;
  sourceSeqEnd: number | null;
  openPanel(options: {
    title: string;
    params: SideChatPanelParams | { selectionKey: string };
  }): boolean;
}

const inFlightOpens = new Map<
  string,
  { target: Pick<OpenSideChatArgs, "openPanel">; run: Promise<void> }
>();

function openKey({
  sourceThreadId,
  anchorText,
  sourceSeqEnd,
}: Pick<
  OpenSideChatArgs,
  "sourceThreadId" | "anchorText" | "sourceSeqEnd"
>): string {
  return `${sourceThreadId}|${sourceSeqEnd ?? "tip"}|${anchorText}`;
}

function openSideChat(args: OpenSideChatArgs): Promise<void> {
  const key = openKey(args);
  const pending = inFlightOpens.get(key);

  if (pending !== undefined) {
    pending.target.openPanel = args.openPanel;

    return pending.run;
  }

  const target = { openPanel: args.openPanel };

  const run = createAndOpenSideChat({
    ...args,
    openPanel: (options) => target.openPanel(options),
  });

  inFlightOpens.set(key, { target, run });
  run.then(
    () => inFlightOpens.delete(key),
    () => inFlightOpens.delete(key),
  );

  return run;
}

async function createAndOpenSideChat({
  sourceThreadId,
  anchorText,
  sourceSeqEnd,
  openPanel,
}: OpenSideChatArgs): Promise<void> {
  const progressId = toast.loading("Opening side chat…");

  try {
    const result = await callBackendRpc("createSideChat", {
      sourceThreadId,
      ...(sourceSeqEnd !== null ? { sourceSeqEnd } : {}),
      anchorText,
    });

    if (
      result &&
      typeof result === "object" &&
      "selectionKey" in result &&
      typeof result.selectionKey === "string"
    ) {
      const opened = openPanel({
        title: "Ask about selection",
        params: { selectionKey: result.selectionKey },
      });

      if (!opened) throw new Error("The selection panel is unavailable.");

      return;
    }

    const opened = openPanel({
      title: PANEL_TAB_TITLE,
      params: {
        threadId: createdThreadId(result),
        sourceThreadId,
        sourceMessageText: anchorText,
        sourceSeqEnd,
      },
    });

    if (!opened) throw new Error("The side panel is unavailable.");
  } catch (error) {
    toast.error(
      `Failed to start side chat: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    throw error;
  } finally {
    toast.dismiss(progressId);
  }
}

function ReplyingTo({ anchorText }: { anchorText: string }) {
  const trimmed = anchorText.trim();
  const quoteId = useId();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  const measureRef = useCallback((node: HTMLDivElement | null) => {
    if (node !== null) {
      setOverflows(node.scrollHeight > node.clientHeight + 1);
    }
  }, []);

  if (trimmed.length === 0) {
    return null;
  }

  const clamped = !expanded;

  return (
    <figure className="mx-1 mb-3 flex max-w-full flex-col gap-1.5 rounded-lg border border-border bg-surface-recessed px-2.5 pt-2 pb-2">
      <figcaption className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Icon
          name="CornerDownRight"
          aria-hidden="true"
          className="size-3.5 shrink-0"
        />
        Replying to
      </figcaption>
      <blockquote className="max-w-full border-l-2 border-border pl-2.5 text-xs leading-5 text-foreground">
        <div
          id={quoteId}
          ref={measureRef}
          className={
            clamped
              ? "max-h-20 overflow-hidden break-words " +
                (overflows
                  ? "[mask-image:linear-gradient(to_bottom,black_calc(100%-1.25rem),transparent)]"
                  : "")
              : "break-words"
          }
        >
          <Markdown
            content={trimmed}
            className="text-xs leading-5 [&_blockquote]:my-1 [&_h1]:mb-1 [&_h1]:mt-0 [&_h1]:text-sm [&_h2]:mb-1 [&_h2]:mt-0 [&_h2]:text-sm [&_h3]:mb-1 [&_h3]:mt-0 [&_h3]:text-xs [&_li]:mb-0 [&_ol]:mb-1 [&_p]:mb-1 [&_ul]:mb-1"
          />
        </div>
      </blockquote>
      {overflows ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-ml-2 self-start text-muted-foreground"
          aria-expanded={expanded}
          aria-controls={quoteId}
          onClick={() => setExpanded((value) => !value)}
        >
          <Icon
            name={expanded ? "ChevronUp" : "ChevronDown"}
            aria-hidden="true"
          />
          {expanded ? "Show less" : "Show full message"}
        </Button>
      ) : null}
    </figure>
  );
}

function SelectionPanel({ operationKey }: { operationKey: string }) {
  const rpc = useRpc<typeof sideChatRpcContract>();

  const [data, setData] = useState<z.infer<typeof selectionSchema> | null>(
    null,
  );

  const [question, setQuestion] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const version = useRef(0);

  const request = useCallback(
    async (value?: string) => {
      const key = ++version.current;
      setBusy(true);

      try {
        const next = await rpc.call("privateSelection", {
          operationKey,
          ...(value === undefined ? {} : { question: value }),
        });

        if (key === version.current) {
          setData(next);
          setNote("");
        }
      } catch {
        if (key === version.current) {
          setData(null);
          setNote(
            "Could not verify this selection. Check access and the original request.",
          );
        }
      } finally {
        if (key === version.current) setBusy(false);
      }
    },
    [operationKey, rpc],
  );

  useEffect(() => {
    void request();
  }, [request]);
  useEffect(() => {
    if (minimized) button.current?.focus();
    else title.current?.focus();
  }, [minimized]);

  if (minimized)
    return (
      <Button
        ref={button}
        className="min-h-11"
        onClick={() => setMinimized(false)}
      >
        Resume private question
      </Button>
    );

  return (
    <section
      className="min-w-0 overflow-auto p-3 text-sm [overflow-wrap:anywhere]"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();

          if (!(e.target instanceof HTMLTextAreaElement)) setMinimized(true);
        }
      }}
    >
      <h2 tabIndex={-1} ref={title} className="font-semibold">
        Ask about selection
      </h2>
      <p role="status">
        {busy
          ? "Checking selection…"
          : note ||
            (data?.status === "pending" ? "Waiting for a verified reply." : "")}
      </p>
      {data && (
        <>
          <p>
            {data.recipient} · {data.destination}
          </p>
          <blockquote className="my-3 whitespace-pre-wrap border-l-2 border-border px-3">
            {data.excerpt}
          </blockquote>
          {data.status === "preview" && (
            <>
              <label>
                Private question
                <textarea
                  className="block min-h-20 w-full rounded-md border border-border bg-background p-2"
                  maxLength={4000}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                />
              </label>
              <p>
                Only this excerpt and question go to {data.recipient} in a new
                private chat.
              </p>
              <Button
                className="min-h-11"
                disabled={busy || !question.trim()}
                onClick={() => void request(question)}
              >
                Send private question
              </Button>
            </>
          )}
          {data.status === "complete" && (
            <p className="whitespace-pre-wrap">{data.result}</p>
          )}
        </>
      )}
      {(!data || data.status !== "preview") && (
        <Button
          className="min-h-11"
          disabled={busy}
          onClick={() => void request()}
        >
          Check request
        </Button>
      )}
      <Button
        className="min-h-11"
        variant="ghost"
        onClick={() => setMinimized(true)}
      >
        Minimize
      </Button>
    </section>
  );
}

function SideChatPanel({ params }: PluginThreadPanelProps) {
  const sdk = useSdk();
  const parsed = parsePanelParams(params);
  const sideChatThreadId = parsed?.threadId ?? null;
  const sourceThreadId = parsed?.sourceThreadId ?? null;

  const sendToMain = useCallback(
    (message: { text: string; threadId: string }) => {
      if (sourceThreadId === null || sideChatThreadId === null) return;
      const text = message.text.trim();

      if (text.length === 0) return;

      const sent = sdk.threads.queuedMessages.create({
        threadId: sourceThreadId,
        input: [{ type: "text", text, mentions: [] }],
        senderThreadId: sideChatThreadId,
      });

      const id = toast.success("Sent to main thread");
      sent.catch((error: unknown) => {
        toast.error(
          `Failed to send to main thread: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { id },
        );
      });
    },
    [sdk, sideChatThreadId, sourceThreadId],
  );

  if (
    params &&
    typeof params === "object" &&
    "selectionKey" in params &&
    typeof params.selectionKey === "string"
  )
    return (
      <SelectionPanel
        key={params.selectionKey}
        operationKey={params.selectionKey}
      />
    );

  if (parsed === null) {
    return (
      <div role="alert" className="flex h-full items-center justify-center">
        <EmptyStateBlock
          icon="AlertCircle"
          tone="error"
          title="This side chat can’t open"
          description="This side chat tab is missing its thread reference. Close the tab and start the side chat again from the message."
        />
      </div>
    );
  }

  const messageActions: ThreadChatMessageAction[] = [
    {
      id: "send-to-main",
      title: "Send to main thread",
      icon: "ArrowTurnBackward",
      roles: ["assistant"],
      run: (message) => sendToMain(message),
    },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ThreadChat
        threadId={parsed.threadId}
        variant="compact"
        layout="contained"
        permissionPolicy="editable"
        className="min-h-0 flex-1"
        leadingContent={<ReplyingTo anchorText={parsed.sourceMessageText} />}
        messageActions={messageActions}
      />
    </div>
  );
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "side-chat-runtime",
    mount({ pluginId }) {
      mountedPluginId = pluginId;

      return () => {
        if (mountedPluginId === pluginId) mountedPluginId = null;
      };
    },
  });
  app.slots.messageAction({
    id: "reply-in-side-chat",
    title: "Reply in side chat",
    icon: "SideChat",
    async run(context: PluginMessageActionContext) {
      const anchorText = context.selectedText ?? context.message.text;
      await openSideChat({
        sourceThreadId: context.threadId,
        anchorText,
        sourceSeqEnd: context.message.sourceSeqEnd,
        openPanel: (options) =>
          context.openPanel({ actionId: PANEL_ACTION_ID, ...options }),
      });
    },
  });
  app.slots.threadPanelAction({
    id: PANEL_ACTION_ID,
    title: "Start side chat",
    icon: "SideChat",
    component: SideChatPanel,
    layout: "flush",
    async run(context: PluginThreadPanelActionContext) {
      await openSideChat({
        sourceThreadId: context.threadId,
        anchorText: "",
        sourceSeqEnd: null,
        openPanel: (options) => context.openPanel(options),
      });
    },
  });
});
