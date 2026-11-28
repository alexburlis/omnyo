import { useCallback, useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyStateBlock } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import {
  definePluginApp,
  Markdown,
  ThreadChat,
  useSdk,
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
  openPanel(options: { title: string; params: SideChatPanelParams }): boolean;
}

const inFlightOpens = new Map<string, Promise<void>>();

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
    return pending;
  }

  const run = createAndOpenSideChat(args);
  inFlightOpens.set(key, run);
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
  let threadId: string;

  try {
    threadId = createdThreadId(
      await callBackendRpc("createSideChat", {
        sourceThreadId,
        ...(sourceSeqEnd !== null ? { sourceSeqEnd } : {}),
        anchorText,
      }),
    );
  } catch (error) {
    toast.error(
      `Failed to start side chat: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    throw error;
  }

  openPanel({
    title: PANEL_TAB_TITLE,
    params: {
      threadId,
      sourceThreadId,
      sourceMessageText: anchorText,
      sourceSeqEnd,
    },
  });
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
