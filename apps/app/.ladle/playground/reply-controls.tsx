import { useRef, type ReactNode } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { BranchPicker } from "@/components/pickers/BranchPicker";
import { MachinePickerUI } from "@/components/pickers/MachinePicker";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { SessionOptionsMenu } from "@/components/pickers/SessionOptionsMenu";
import { ComposerRailExtras } from "@/components/promptbox/ComposerRailExtras";
import {
  ComposerControl,
  ComposerLane,
  ComposerToolbar,
} from "@/components/promptbox/ComposerToolbar";
import { COMPOSER_TOOL_BUTTON_CLASS } from "@/components/promptbox/composer-tool-button";
import { ExecutionControls } from "@/components/promptbox/ExecutionControls";
import { PromptBoxActionsMenu } from "@/components/promptbox/PromptBoxActionsMenu";
import { ThreadContextWindowIndicator } from "@/components/thread/timeline/ThreadContextWindowIndicator";
import {
  HOST_IDS,
  makeHost,
  makeExecutionControlsProps,
  storyModelOption,
  STORY_CODEX_MODELS,
  STORY_CODEX_REASONING,
  STORY_FAST_SERVICE_TIERS,
} from "../story-fixtures";
import type { Setup } from "./inbox";

type Change = (patch: Partial<Setup>) => void;

const hosts = [
  makeHost({ id: HOST_IDS.local, name: "Mac Pro" }),
  makeHost({ id: HOST_IDS.remote, name: "Shilu Macbook Pro" }),
];

const models = [
  storyModelOption("6.3-astra", "6.3-Astra", STORY_CODEX_REASONING, {
    serviceTierOptions: STORY_FAST_SERVICE_TIERS,
  }),
  ...STORY_CODEX_MODELS,
];

const execution = makeExecutionControlsProps();

const catalog = {
  providers: execution.catalog.providers.filter((p) => p.id === "codex"),
  modelOptions: models,
  verified: true,
};

const provider = {
  selectedId: "codex",
  options: execution.provider.options?.filter((p) => p.value === "codex"),
};

export function SampleModelPicker({
  model,
  fast,
  change,
}: Pick<Setup, "model" | "fast"> & { change: Change }) {
  const active =
    models.find((item) => model.startsWith(item.label + " ")) ?? models[0];

  const reasoning =
    STORY_CODEX_REASONING.find(
      (item) => model === active.label + " " + item.label,
    )?.value ?? "high";

  function select(id: string, level: string, tier?: string) {
    const next = models.find((item) => item.value === id) ?? active;
    const effort = STORY_CODEX_REASONING.find((item) => item.value === level);
    change({
      model: next.label + " " + (effort?.label ?? level),
      fast: tier === undefined ? fast : tier === "fast",
    });
  }

  return (
    <ExecutionControls
      catalog={catalog}
      provider={provider}
      model={{
        ...execution.model,
        options: models,
        active: { model: active.value },
        selected: active.value,
        onChange: (id) => select(id, reasoning),
      }}
      reasoning={{
        options: STORY_CODEX_REASONING,
        value: reasoning,
        onChange: (level) => select(active.value, level),
      }}
      serviceTier={{
        supported: true,
        value: fast ? "fast" : undefined,
        options: STORY_FAST_SERVICE_TIERS,
        onChange: (tier) => change({ fast: tier === "fast" }),
      }}
      selection={{
        onChange: (pick) =>
          select(pick.model, pick.reasoningLevel, pick.serviceTier),
      }}
    />
  );
}

export function ReplyControls({
  setup,
  change,
  attach,
  insert,
  children,
}: {
  setup: Setup;
  change: Change;
  attach: () => void;
  insert: (text: string) => void;
  children: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const narrow = useIsCompactViewport();
  const { model, fast, machine, branch, permissions, mode } = setup;

  return (
    <ComposerToolbar enabled arranged narrow={narrow} rowRef={row}>
      <div
        ref={row}
        role="group"
        aria-label="Reply controls"
        data-promptbox-action-row=""
        className="flex min-w-0 items-center gap-1"
      >
        <div
          data-composer-side="left"
          data-promptbox-standard-actions=""
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] has-[~[data-composer-side=right]_[data-composer-shrinkable]]:flex-none"
        >
          <ComposerLane side="left" />
          <ComposerControl name="Add">
            <PromptBoxActionsMenu
              actions={[
                { kind: "skills", text: "/" },
                { kind: "plan", text: "/plan" },
                { kind: "goal", text: "/goal" },
              ]}
              onAttach={attach}
              onAction={(action) => insert(action.text)}
            />
          </ComposerControl>
          <SampleModelPicker model={model} fast={fast} change={change} />
          <ComposerControl name="Session options" fold>
            <SessionOptionsMenu
              options={[
                {
                  type: "select",
                  id: "mode",
                  category: "mode",
                  label: "Mode",
                  value: mode,
                  pendingValue: null,
                  description: null,
                  values: ["Chat", "Plan"].map((id) => ({
                    id,
                    label: id,
                    group: null,
                    description: null,
                  })),
                },
              ]}
              choices={{ mode }}
              onChange={(_, value) => change({ mode: String(value) })}
            />
          </ComposerControl>
        </div>
        <div
          data-composer-side="right"
          data-promptbox-standard-actions=""
          className="ml-auto flex min-w-0 shrink-0 items-center justify-end-safe gap-1 overflow-x-auto [scrollbar-width:none] max-md:gap-0 has-[[data-composer-shrinkable]]:flex-1 has-[[data-composer-shrinkable]]:shrink"
        >
          <ComposerLane side="right" />
          <ComposerControl name="Machine" fold>
            <MachinePickerUI
              hosts={hosts}
              localDaemonHostId={HOST_IDS.local}
              primaryHostId={HOST_IDS.local}
              selectedHostId={
                hosts.find((host) => host.name === machine)?.id ?? null
              }
              onChange={(id) =>
                change({
                  machine:
                    hosts.find((host) => host.id === id)?.name ?? machine,
                })
              }
              muted
              className="max-w-36"
            />
          </ComposerControl>
          <ComposerRailExtras>
            {branch && (
              <ComposerControl name="Branch" fold>
                <BranchPicker
                  muted
                  variant="option"
                  className="max-w-36"
                  value={branch}
                  options={["main", "launcher/dock", "New worktree"]}
                  onChange={(value) => change({ branch: value })}
                />
              </ComposerControl>
            )}
            <ComposerControl name="Permissions" fold>
              <OptionPicker
                label="Approvals"
                align="end"
                contentClassName="max-w-72"
                options={[
                  {
                    value: "Ask for approval",
                    label: "Ask for approval",
                    menuIconName: "ShieldCheck",
                  },
                  {
                    value: "Read only",
                    label: "Read only",
                    menuIconName: "Eye",
                  },
                ]}
                value={permissions}
                onChange={(value) => change({ permissions: value })}
                trigger={
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className={COMPOSER_TOOL_BUTTON_CLASS}
                    aria-label={"Approvals: " + permissions}
                  >
                    <Icon
                      name={permissions === "Read only" ? "Eye" : "ShieldCheck"}
                      className="size-4"
                    />
                  </Button>
                }
              />
            </ComposerControl>
          </ComposerRailExtras>
          <ComposerControl name="Context" fold>
            <ThreadContextWindowIndicator
              usage={{
                usedTokens: 37120,
                modelContextWindow: 128000,
                estimated: false,
              }}
            />
          </ComposerControl>
          <ComposerControl name="Voice">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Insert sample transcript"
              className={COMPOSER_TOOL_BUTTON_CLASS}
              onClick={() =>
                insert("Try pausing the waveform when the microphone is muted.")
              }
            >
              <Icon name="Mic" className="size-4" />
            </Button>
          </ComposerControl>
          <ComposerControl name="Send">
            <div className="flex items-center gap-1">{children}</div>
          </ComposerControl>
        </div>
      </div>
    </ComposerToolbar>
  );
}
