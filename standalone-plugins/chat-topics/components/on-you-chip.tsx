import { chatTapOptions } from "../lib/chat-tap.ts";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  experimental_useAppNavigate,
  experimental_useInboxSnapshot,
  useComposer,
  useSdk,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import { matchOnYou, onYouCandidates } from "../lib/on-you.ts";

export function OnYouChip() {
  const composer = useComposer();
  const sdk = useSdk();
  const navigate = experimental_useAppNavigate();
  const { snapshot } = experimental_useInboxSnapshot();

  const candidates = useMemo(
    () => (snapshot === null ? null : onYouCandidates(snapshot)),
    [snapshot],
  );

  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<{ waitId: string; text: string } | null>(null);
  const match = candidates === null ? null : matchOnYou(composer.text, candidates, dismissed);

  if (match === null) return null;

  const plain = composer.draft.mentions.length === 0 && composer.attachmentCount === 0;

  const sendThere = () => {
    const text = composer.text;
    setFailed(null);
    composer.replace({ text: "", mentions: [] });
    navigate.toThread(match.threadId);

    sdk.threads
      .send({
        threadId: match.threadId,
        input: [{ type: "text", text, mentions: [] }],
        mode: "auto",
      })
      .catch(() => {
        composer.insert(text, { at: "end", block: true });
        setFailed({ waitId: match.waitId, text });
        toast.error("The reply was not sent. Your draft was restored in the original chat.");
      });
  };

  return (
    <ResourceContextMenu
      label={match.title}
      items={[
        ...(plain
          ? [
              {
                label: "Send there instead",
                onSelect: sendThere,
              },
            ]
          : []),
        {
          label: `Open ${match.title}`,
          icon: "ArrowUpRight",
          onSelect: () => navigate.toThread(match.threadId, chatTapOptions()),
        },
        { kind: "separator" },
        {
          label: "Dismiss",
          icon: "X",
          onSelect: () => {
            setFailed(null);
            setDismissed(new Set([...dismissed, match.waitId]));
          },
        },
      ]}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
    >
      <Notice
        role="status"
        heading="On you:"
        actions={
          <>
            {plain ? (
              <Button variant="soft" size="xs" onClick={sendThere}>
                Send there instead
              </Button>
            ) : (
              <Button
                variant="soft"
                size="xs"
                className="max-w-56"
                onClick={() => navigate.toThread(match.threadId, chatTapOptions())}
              >
                <span className="min-w-0 truncate">Open {match.title}</span>
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss"
              onClick={() => {
                setFailed(null);
                setDismissed(new Set([...dismissed, match.waitId]));
              }}
            >
              <Icon name="X" aria-hidden />
            </Button>
          </>
        }
        footer={
          failed?.waitId === match.waitId && failed.text === composer.text ? (
            <span className="text-destructive-text">Not sent; your draft is still here.</span>
          ) : null
        }
      >
        {match.event}
      </Notice>
    </ResourceContextMenu>
  );
}
