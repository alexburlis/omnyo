import { useEffect, useState } from "react";
import {
  experimental_useAppNavigate,
  experimental_useScope,
  useRpc,
  type PluginMessageActionContext,
  type PluginThreadPanelProps,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  botMemoryContract,
  Destination,
  MemorySelection,
  Receipt,
} from "./bot-memory-contract.js";
import { path, useKnowledgeAccess } from "./bot-knowledge-panel.js";
import { BotLearningHistory } from "./bot-learning-history.js";

export const rememberAction = {
  id: "remember-selection",
  title: "Remember selection",
  icon: "Brain",
} as const;

const action =
  "h-auto min-h-7 max-w-full whitespace-normal pointer-coarse:min-h-11";

const invalid =
  "Select 1–400 characters that occur only once in the message. Leave out leading and trailing spaces.";

async function digest(text: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );

  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

export async function openRemember({
  threadId,
  message,
  selectedText,
  openPanel,
}: PluginMessageActionContext) {
  const seq = message.experimental_messageSeq;
  const start = selectedText ? message.text.indexOf(selectedText) : -1;

  if (
    threadId !== message.threadId ||
    !Number.isSafeInteger(seq) ||
    seq < 1 ||
    !selectedText ||
    selectedText.length > 400 ||
    selectedText.trim() !== selectedText ||
    /[\uD800-\uDFFF]/u.test(selectedText) ||
    start < 0 ||
    message.text.lastIndexOf(selectedText) !== start
  ) {
    openPanel({ actionId: rememberAction.id });

    return;
  }

  const [revision, hash] = await Promise.all([
    digest(message.text),
    digest(selectedText),
  ]);

  openPanel({
    actionId: rememberAction.id,
    params: {
      threadId,
      messageId: String(seq),
      start,
      end: start + selectedText.length,
      revision,
      digest: hash,
    },
  });
}

function selectionFromPanel({
  params: p,
  threadId,
}: PluginThreadPanelProps): MemorySelection | null {
  if (
    !p ||
    typeof p !== "object" ||
    Array.isArray(p) ||
    p.threadId !== threadId ||
    typeof p.messageId !== "string" ||
    !/^[1-9][0-9]{0,15}$/u.test(p.messageId) ||
    !Number.isSafeInteger(Number(p.messageId)) ||
    typeof p.revision !== "string" ||
    !/^[0-9a-f]{64}$/u.test(p.revision) ||
    typeof p.digest !== "string" ||
    !/^[0-9a-f]{64}$/u.test(p.digest) ||
    typeof p.start !== "number" ||
    typeof p.end !== "number" ||
    !Number.isSafeInteger(p.start) ||
    !Number.isSafeInteger(p.end) ||
    p.start < 0 ||
    p.start >= p.end ||
    p.end - p.start > 400
  )
    return null;
  const { messageId, start, end, revision, digest } = p;

  return { threadId, messageId, start, end, revision, digest };
}

export function RememberPanel(props: PluginThreadPanelProps) {
  const selection = selectionFromPanel(props);

  if (!selection)
    return (
      <p role="status" className="p-3 text-sm">
        {invalid}
      </p>
    );

  return <Choose key={JSON.stringify(selection)} selection={selection} />;
}

function Choose({ selection }: { selection: MemorySelection }) {
  const { projectId } = experimental_useScope();
  const { current, active, targets, refresh } = useKnowledgeAccess();
  const [selected, setSelected] = useState<string>();

  const options = Array.isArray(targets)
    ? targets.filter((d) => !projectId || d.target.projectId === projectId)
    : [];

  const destination = options.find((d) => path(d) === selected);

  return (
    <section
      aria-label="Remember selection"
      className="h-full min-w-0 space-y-3 overflow-y-auto p-3 text-sm [overflow-wrap:anywhere]"
    >
      {!active ? (
        <p role="status">Reconnect to verify private knowledge.</p>
      ) : !current ? (
        <p role="status">Checking private assignments…</p>
      ) : targets === "unavailable" ? (
        <>
          <p role="status">Memory is unavailable. Check assignment access.</p>
          <Button type="button" className={action} onClick={refresh}>
            Check again
          </Button>
        </>
      ) : !destination ? (
        <>
          <p>
            Choose a private bot in the same project. Only the selected text can
            be saved.
          </p>
          {selected && (
            <p role="status">That assignment is no longer available.</p>
          )}
          {options.length === 0 && <p>No private assignments are available.</p>}
          {options.map((d) => (
            <Button
              className={action}
              key={path(d)}
              type="button"
              variant="outline"
              onClick={() => setSelected(path(d))}
            >
              {d.name} · {d.project}
            </Button>
          ))}
        </>
      ) : null}
      {destination && (
        <div hidden={!current}>
          <Review
            key={selected}
            destination={destination}
            selection={selection}
            current={current}
            cancel={() => setSelected(undefined)}
          />
        </div>
      )}
    </section>
  );
}

type Decision =
  | { kind: "draft" }
  | { kind: "saving" | "unknown" | "checking"; operationKey: string }
  | { kind: "unsaved" }
  | { kind: "saved"; receipt: Receipt };

function Review({
  selection,
  destination,
  current,
  cancel,
}: {
  selection: MemorySelection;
  destination: Destination;
  current: boolean;
  cancel: () => void;
}) {
  const rpc = useRpc<typeof botMemoryContract>();
  const nav = experimental_useAppNavigate();
  const { target } = destination;
  const [literal, setLiteral] = useState<string | null>();
  const [subject, setSubject] = useState("");
  const [property, setProperty] = useState("Note");
  const [decision, setDecision] = useState<Decision>({ kind: "draft" });
  const editing = decision.kind === "draft";
  useEffect(() => {
    let live = true;
    setLiteral(undefined);

    if (!current || !editing) return;
    void rpc
      .call("botMemorySelection", { target, selection })
      .then(async ({ literal }) => {
        const matches =
          literal.length === selection.end - selection.start &&
          literal === literal.trim() &&
          (await digest(literal)) === selection.digest;

        if (live) setLiteral(matches ? literal : null);
      })
      .catch(() => {
        if (live) setLiteral(null);
      });

    return () => {
      live = false;
    };
  }, [current, editing, rpc, selection, target]);

  async function remember() {
    if (!current || !editing || !literal || !subject.trim() || !property.trim())
      return;
    const operationKey = crypto.randomUUID();
    setDecision({ kind: "saving", operationKey });

    try {
      const receipt = await rpc.call("botMemoryRemember", {
        target,
        selection,
        operationKey,
        draft: {
          subject: subject.trim(),
          property: property.trim(),
          kind: "fact",
          value: literal,
          summary: literal,
          expected: null,
          conditions: "",
          exception: "",
          reason: "Selected by the owner from a chat.",
        },
      });

      setDecision({ kind: "saved", receipt });
    } catch {
      setDecision({ kind: "unknown", operationKey });
    }
  }

  async function checkReceipt() {
    if (!current || decision.kind !== "unknown") return;
    const { operationKey } = decision;
    setDecision({ kind: "checking", operationKey });

    try {
      const receipt = await rpc.call("botMemoryReceipt", {
        target,
        operationKey,
      });

      setDecision(receipt ? { kind: "saved", receipt } : { kind: "unsaved" });
    } catch {
      setDecision({ kind: "unknown", operationKey });
    }
  }

  if (decision.kind === "saved")
    return (
      <>
        <BotLearningHistory
          destination={destination}
          client={rpc}
          initialReceipt={decision.receipt}
          availability={current ? "ready" : "unavailable"}
        />
        <Button
          className={action}
          type="button"
          variant="link"
          onClick={() =>
            nav.toPluginPanel("knowledge", { subPath: path(destination) })
          }
        >
          Open knowledge and history
        </Button>
      </>
    );

  return (
    <div className="space-y-3">
      <h3 className="font-medium">
        {destination.name} · {destination.project} · Private to you
      </h3>
      {decision.kind === "unknown" ? (
        <>
          <p role="status">
            Save unconfirmed. Check the receipt before trying again.
          </p>
          <Button className={action} type="button" onClick={checkReceipt}>
            Check receipt
          </Button>
        </>
      ) : decision.kind === "unsaved" ? (
        <p role="status">
          No receipt found. Check the source, learning settings and current
          facts, then select the message again.
        </p>
      ) : !editing ? (
        <p role="status">
          {decision.kind === "saving" ? "Saving…" : "Checking receipt…"}
        </p>
      ) : literal === null ? (
        <p role="status">
          Selection unavailable. Check Remember, the project and source, then
          select the message again.
        </p>
      ) : !literal ? (
        <p role="status">Verifying the selected text…</p>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void remember();
          }}
        >
          <blockquote className="whitespace-pre-wrap border-l pl-2">
            {literal}
          </blockquote>
          <label className="block">
            Subject
            <Input
              required
              maxLength={256}
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
            />
          </label>
          <label className="block">
            Property
            <Input
              required
              maxLength={256}
              value={property}
              onChange={(event) => setProperty(event.target.value)}
            />
          </label>
          <p>
            Remember saves only this selection and its labels as a private fact
            linked to the source message.
          </p>
          <Button
            type="submit"
            className={action}
            disabled={!subject.trim() || !property.trim()}
          >
            Remember
          </Button>
        </form>
      )}
      {(editing || decision.kind === "unsaved") && (
        <Button
          className={action}
          type="button"
          variant="outline"
          onClick={cancel}
        >
          Cancel
        </Button>
      )}
    </div>
  );
}
