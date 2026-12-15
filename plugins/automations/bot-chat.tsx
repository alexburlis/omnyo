import { useEffect, useState } from "react";
import {
  experimental_useAppNavigate,
  experimental_useScope,
  useComposer,
  useRealtime,
  useRpc,
  type PluginMessageActionContext,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { BotEditor, panelClass, type Seed } from "./bot-editor.js";
import {
  ProfileUnavailable,
  profilePath,
  chatReturnKey,
} from "./bot-profiles.js";
import {
  type profileContract,
  type BotProposal,
} from "./src/bot-profile-contract.js";
import { useBotProfiles } from "./use-bot-profiles.js";
import { CREATE_AUTOMATION_PROMPT } from "./composer.js";

const pending = new Map<string, Seed>();

export function messageBot({
  threadId,
  composer,
  selectedText,
  message,
}: PluginMessageActionContext) {
  const selection = window.getSelection();

  const range = selection?.rangeCount
    ? selection.getRangeAt(0).cloneRange()
    : null;

  pending.set(threadId, {
    threadId,
    messageId: message.id,
    excerpt: selectedText ?? message.text,
  });

  if (!composer?.experimental_openPopup("review-bot")) {
    pending.delete(threadId);
    throw new Error("Open the chat composer to review a bot.");
  }

  if (range) ranges.set(threadId, range);
  else ranges.delete(threadId);
}

const ranges = new Map<string, Range>();

export function ProposalBanner() {
  const composer = useComposer();
  const rpc = useRpc<typeof profileContract>();

  const threadId =
    composer.scope.kind === "thread" ? composer.scope.threadId : null;

  const [reason, setReason] = useState("");
  const [offer, setOffer] = useState<string | null>(null);
  useRealtime("automations", (event) => {
    if (
      threadId &&
      event &&
      typeof event === "object" &&
      "kind" in event &&
      event.kind === "bot-proposal" &&
      "threadId" in event &&
      event.threadId === threadId
    )
      setOffer(threadId);
  });

  if (!threadId) return null;

  const explicit = /^\s*create (?:a |an )?(?:new )?bot\b/iu.test(
    composer.draft.text,
  );

  if (!explicit && offer !== threadId) return null;

  return (
    <div className="flex flex-wrap gap-2 text-sm">
      <Button
        variant="outline"
        className="max-sm:min-h-11"
        onClick={async () => {
          if (offer === threadId) {
            let proposal: BotProposal;

            try {
              proposal = await rpc.call("bot_profile_proposal", { threadId });
            } catch {
              setReason("Verify Bot access in Settings to read this proposal.");

              return;
            }

            if (!proposal) {
              setOffer(null);

              return;
            }

            pending.set(threadId, { threadId, proposal });
          }

          composer.experimental_openPopup("review-bot");
        }}
      >
        Review bot
      </Button>
      {reason && <span role="alert">{reason}</span>}
      {offer && (
        <Button variant="ghost" onClick={() => setOffer(null)}>
          Dismiss
        </Button>
      )}
    </div>
  );
}

export function ChatBot() {
  const composer = useComposer();
  const navigate = experimental_useAppNavigate();
  const { projectId } = experimental_useScope();

  const threadId =
    composer.scope.kind === "new-thread" ? undefined : composer.scope.threadId;

  const [seed] = useState<Seed>(
    () =>
      (threadId && pending.get(threadId)) || {
        role: composer.draft.text,
        threadId,
      },
  );

  const [stage, setStage] = useState<"choice" | "review">("choice");
  const [proposalError, setProposalError] = useState(false);
  const [proposal, setProposal] = useState<BotProposal>(null);
  const rpc = useRpc<typeof profileContract>();

  const project =
    composer.scope.kind === "new-thread" ? composer.scope.projectId : projectId;

  const { data, error, load } = useBotProfiles(project);
  const [selectedProposal, setSelectedProposal] = useState<BotProposal>(null);
  useEffect(() => {
    if (!threadId) return;
    pending.delete(threadId);
    let active = true;

    if (data && !seed.excerpt && !seed.proposal && !seed.role)
      void rpc.call("bot_profile_proposal", { threadId }).then(
        (p) => {
          if (active) {
            setProposal(p);
            setProposalError(false);
          }
        },
        () => {
          if (active) setProposalError(true);
        },
      );

    return () => {
      active = false;
    };
  }, [threadId, rpc, data, seed]);

  function close() {
    composer.experimental_closePopup();

    if (threadId) {
      const range = ranges.get(threadId);
      ranges.delete(threadId);

      if (range)
        requestAnimationFrame(() => {
          if (!range.commonAncestorContainer.isConnected) return;
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        });
    }
  }

  const text = seed.proposal?.role ?? seed.role ?? seed.excerpt ?? "";

  return (
    <section className={panelClass + " max-h-[65dvh] overflow-y-auto p-3"}>
      {stage === "choice" ? (
        <>
          {proposalError && (
            <p role="alert">
              Proposal unavailable. Check this chat and Bot access.
            </p>
          )}
          <h2 className="font-semibold">One request or an ongoing role?</h2>
          <p className="whitespace-pre-wrap">
            {text || "Start with a blank role."}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={close}>
              Use once
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                close();
                navigate.toCompose({
                  initialPrompt: CREATE_AUTOMATION_PROMPT + text,
                  focusPrompt: true,
                });
              }}
            >
              Schedule only
            </Button>
            <Button onClick={() => setStage("review")}>Review bot</Button>
            {proposal && (
              <Button
                variant="outline"
                onClick={() => {
                  if (threadId) {
                    setSelectedProposal(proposal);
                    setStage("review");
                  }
                }}
              >
                Review proposed {proposal.name || "bot"}
              </Button>
            )}
          </div>
          <p>
            Use once keeps this chat unchanged. Schedule only opens Automations
            setup.
          </p>
        </>
      ) : data ? (
        <BotEditor
          key={data.ownerKey}
          data={data}
          initialProject={project}
          mode={{
            kind: "create",
            seed: selectedProposal
              ? { threadId, proposal: selectedProposal }
              : seed,
          }}
          onCancel={close}
          onOpen={(id, project, assignment) => {
            if (threadId && assignment)
              sessionStorage.setItem(
                chatReturnKey(data.ownerKey, assignment),
                threadId,
              );
            close();
            navigate.toPluginPanel("automations", {
              subPath: profilePath(id, project, assignment),
              open: threadId ? "tab" : "here",
            });
          }}
        />
      ) : (
        <ProfileUnavailable error={error} retry={load} />
      )}
    </section>
  );
}
