import { useEffect, useRef, useState } from "react";
import {
  experimental_useAppNavigate,
  useRpc,
  type PluginRpcResult,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { botMemoryContract, Destination } from "./bot-memory-contract.js";
import type { turnContract } from "./bot-memory-tools.js";
import type { LearningPolicy } from "./bot-memory-turn.js";
import type { TurnReceipt } from "./bot-memory-context.js";
import { BotLearningHistory } from "./bot-learning-history.js";
import { BotLearningControls, BotMemoryReceipt } from "./bot-memory-receipt.js";

type Settings = PluginRpcResult<typeof turnContract.botLearningSettings>;

type PolicyView =
  | { kind: "loading" | "unavailable" }
  | { kind: "ready" | "saving" | "saved"; settings: Settings };

type Props = {
  destination: Destination;
  active: boolean;
  turnId?: string;
  refresh: () => void;
  openRun: (id: string) => void;
};

export function BotKnowledgeWorkspace({
  destination,
  active,
  turnId,
  refresh,
  openRun,
}: Props) {
  const nav = experimental_useAppNavigate();
  const rpc = useRpc<typeof turnContract>();
  const history = useRpc<typeof botMemoryContract>();
  const { target } = destination;
  const [policy, setPolicy] = useState<PolicyView>({ kind: "loading" });
  const [receipt, setReceipt] = useState<TurnReceipt | null>();
  const [detail, setDetail] = useState<{ id: string }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const version = useRef(0);

  useEffect(() => {
    const token = ++version.current;
    setReceipt(undefined);
    setPolicy({ kind: "loading" });

    if (!active) return;
    void rpc.call("botLearningSettings", { target }).then(
      (settings) => {
        if (version.current === token) setPolicy({ kind: "ready", settings });
      },
      () => {
        if (version.current === token) setPolicy({ kind: "unavailable" });
      },
    );

    if (turnId)
      void rpc.call("botContextReceipt", { target, turnId }).then(
        (result) => {
          if (version.current === token) setReceipt(result);
        },
        () => {
          if (version.current === token) setReceipt(null);
        },
      );

    return () => {
      version.current = token + 1;
    };
  }, [active, rpc, target, turnId]);

  useEffect(() => {
    if (detail) heading.current?.focus();
  }, [detail]);

  const settings = "settings" in policy ? policy.settings : undefined;
  const saving = policy.kind === "saving";

  async function change(values: LearningPolicy) {
    if (!active || !settings || settings.canChange !== true || saving) return;
    const token = version.current;
    setPolicy({ kind: "saving", settings });

    try {
      const updated = await rpc.call("botLearningChange", {
        target,
        expected: settings.revision,
        values,
      });

      if (version.current === token)
        setPolicy({ kind: "saved", settings: updated });
    } catch {
      if (version.current === token) setPolicy({ kind: "unavailable" });
    }
  }

  return (
    <div className="space-y-3">
      {active &&
        turnId &&
        (receipt ? (
          <BotMemoryReceipt
            key={receipt.requestId}
            receipt={receipt}
            initiallyOpen
            onOpen={(head) => setDetail({ id: head.id })}
            onWrong={async (head) => {
              const token = version.current;

              const updated = await rpc.call("botContextWrong", {
                target,
                turnId,
                head,
              });

              if (version.current === token) setReceipt(updated);
            }}
          />
        ) : receipt === null ? (
          <p role="status">
            Turn receipt unavailable. Check access and reopen this request.
          </p>
        ) : (
          <p role="status">Checking the turn receipt…</p>
        ))}
      {active &&
        (settings ? (
          <div>
            <BotLearningControls
              project={destination.name + " · " + destination.project}
              value={settings.effective}
              allowed={settings.allowed}
              disabled={settings.canChange !== true || saving}
              onChange={change}
            />
            {settings.canChange !== true && (
              <p>
                Only an authorized administrator can change learning settings.
              </p>
            )}
            <p role="status">
              {saving
                ? "Saving learning settings…"
                : policy.kind === "saved"
                  ? "Learning settings saved."
                  : ""}
            </p>
          </div>
        ) : policy.kind === "unavailable" ? (
          <>
            <p role="status">
              Learning settings unconfirmed. Check current access and settings
              before making changes.
            </p>
            <Button
              type="button"
              className="min-h-7 pointer-coarse:min-h-11"
              variant="outline"
              onClick={refresh}
            >
              Refresh settings
            </Button>
          </>
        ) : (
          <p role="status">Checking learning settings…</p>
        ))}
      {detail && (
        <h3 ref={heading} tabIndex={-1}>
          Fact history
        </h3>
      )}
      <BotLearningHistory
        key={detail?.id}
        destination={destination}
        client={history}
        openRun={openRun}
        openSource={(_, object) => nav.toThread(object.split("#msg=")[0]!)}
        initialFact={detail?.id}
        availability={active ? "ready" : "unavailable"}
        canRemember={
          settings?.effective.remember === true &&
          settings.allowed.remember &&
          !saving
        }
      />
    </div>
  );
}
