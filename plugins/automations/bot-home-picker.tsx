import { useEffect, useState } from "react";
import {
  useRpc,
  useComposer,
  experimental_useAppNavigate,
  type PluginMessageActionContext,
  type PluginThreadPanelProps,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { BotHome } from "./bot-home.js";
import type {
  botHomeContract,
  HomeSelection,
  HomeRecipient,
} from "./src/bot-home-contract.js";

export const privateAskPanel = "private-ask";

async function digest(text: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );

  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

export const reportPanel = "starter-bug";

export function openPrivateAsk(context: PluginMessageActionContext) {
  return openSelection(context, privateAskPanel);
}

export function openReport(context: PluginMessageActionContext) {
  if (!context.selectedText?.trim() || context.selectedText.length > 2048)
    return false;

  return openSelection(context, reportPanel);
}

async function openSelection(
  { threadId, message, selectedText, openPanel }: PluginMessageActionContext,
  actionId: typeof privateAskPanel | typeof reportPanel,
) {
  if (threadId !== message.threadId) return false;

  if (selectedText === undefined)
    return openPanel({ actionId: privateAskPanel });
  const start = message.text.indexOf(selectedText);

  if (
    !selectedText ||
    selectedText.length > 16384 ||
    start < 0 ||
    message.text.lastIndexOf(selectedText) !== start ||
    !Number.isSafeInteger(message.experimental_messageSeq)
  )
    return false;

  const [revision, excerptDigest] = await Promise.all([
    digest(message.text),
    digest(selectedText),
  ]);

  return openPanel({
    actionId,
    params: {
      kind: "picked",
      threadId,
      messageId: String(message.experimental_messageSeq),
      revision,
      start,
      end: start + selectedText.length,
      digest: excerptDigest,
    },
  });
}

export function picked(
  props: PluginThreadPanelProps,
): HomeSelection | undefined {
  const p = props.params;

  if (
    !p ||
    typeof p !== "object" ||
    Array.isArray(p) ||
    p.kind !== "picked" ||
    p.threadId !== props.threadId ||
    typeof p.messageId !== "string" ||
    typeof p.revision !== "string" ||
    typeof p.start !== "number" ||
    typeof p.end !== "number" ||
    typeof p.digest !== "string"
  )
    return;

  return {
    kind: "picked",
    threadId: props.threadId,
    messageId: p.messageId,
    revision: p.revision,
    start: p.start,
    end: p.end,
    digest: p.digest,
  };
}

export function PrivateStatusBanner() {
  const { scope } = useComposer();

  return scope.kind === "thread" ? (
    <SourceLinks key={scope.threadId} threadId={scope.threadId} />
  ) : null;
}

function SourceLinks({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof botHomeContract>();
  const nav = experimental_useAppNavigate();
  const [links, setLinks] = useState<HomeRecipient[]>([]);
  useEffect(() => {
    let version = 0;

    function clear() {
      version++;
      setLinks([]);
    }

    function load() {
      const request = ++version;
      void rpc.call("bot_home_targets", { threadId, statusOnly: true }).then(
        (items) => {
          if (request === version)
            setLinks(items.filter((item) => item.hasConversation));
        },
        () => {
          if (request === version) clear();
        },
      );
    }

    load();
    window.addEventListener("omnyo-private-ask", load);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", load);
    window.addEventListener("focus", load);

    return () => {
      version++;
      window.removeEventListener("omnyo-private-ask", load);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", load);
      window.removeEventListener("focus", load);
    };
  }, [rpc, threadId]);

  if (!links.length) return null;

  return (
    <div className="flex flex-wrap gap-1">
      {links.map(({ target: t, name }) => (
        <Button
          key={t.assignmentId}
          variant="link"
          className="min-h-11 h-auto whitespace-normal break-words"
          onClick={() =>
            nav.toPluginPanel("automations", {
              subPath: ["home", t.projectId, t.assignmentId, t.generation].join(
                "/",
              ),
            })
          }
        >
          Private status with @{name}
        </Button>
      ))}
    </div>
  );
}

export function PrivateAskPanel(props: PluginThreadPanelProps) {
  return (
    <ChooseRecipient
      key={JSON.stringify([props.threadId, props.params])}
      {...props}
    />
  );
}

function ChooseRecipient(props: PluginThreadPanelProps) {
  const { threadId } = props;
  const rpc = useRpc<typeof botHomeContract>();
  const [options, setOptions] = useState<HomeRecipient[]>();
  const [chosen, setChosen] = useState<HomeRecipient>();
  const [unavailable, setUnavailable] = useState(false);
  const selection = picked(props);
  useEffect(() => {
    let active = true;

    const load = () => {
      void rpc.call("bot_home_targets", { threadId }).then(
        (items) => {
          if (active) setOptions(items);
        },
        () => {
          if (active) setUnavailable(true);
        },
      );
    };

    const clear = () => {
      active = false;
      setChosen(undefined);
      setOptions(undefined);
    };

    const resume = () => {
      active = true;
      setUnavailable(false);
      load();
    };

    load();
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", resume);

    return () => {
      active = false;
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", resume);
    };
  }, [rpc, threadId]);

  if (unavailable || (props.params !== null && !selection))
    return (
      <p role="status">
        Private Ask unavailable. Check your access and select the message again.
      </p>
    );

  if (!options) return <p role="status">Checking private assignments…</p>;

  if (!options.length)
    return <p role="status">No bot is assigned to this project.</p>;

  if (chosen)
    return (
      <BotHome
        target={chosen.target}
        selection={selection}
        sourceThreadId={threadId}
      />
    );

  return (
    <section
      className="grid gap-2 text-sm"
      aria-label="Choose a private recipient"
    >
      <p>Choose who receives your question. Nothing is posted to this chat.</p>
      {options.map((item) => (
        <Button
          variant="outline"
          className="min-h-11 h-auto whitespace-normal break-words"
          key={JSON.stringify(item.target)}
          onClick={() => setChosen(item)}
        >
          {`${item.hasConversation ? "Open private status with" : "Ask"} @${item.name} · ${item.project}`}
        </Button>
      ))}
    </section>
  );
}
