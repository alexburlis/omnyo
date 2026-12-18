import {
  useTasksRpc,
  useTasksQuery,
  useWorkSession,
  type TasksRpc,
} from "../../shell/data.js";
import { errorMessage } from "../../shared/errors.js";
import { useState } from "react";
import {
  experimental_PermissionModePicker as PermissionModePicker,
  experimental_ProviderModelPicker as ProviderModelPicker,
  type ExperimentalProviderModelPickerValue,
} from "@omnyo/plugin-sdk/app";
import type { Preset, PresetPermissionMode } from "../../shared/contract.js";
import { PRESET_ENVIRONMENT_KINDS } from "../../shared/contract.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "./shared.js";

type ReasoningLevel = ExperimentalProviderModelPickerValue["reasoningLevel"];

type EnvironmentKind = (typeof PRESET_ENVIRONMENT_KINDS)[number];

export const PERMISSION_LABELS: Record<PresetPermissionMode, string> = {
  "accept-edits": "Accept Edits",
  auto: "Approve for me",
  full: "Full Access",
};

const ENVIRONMENT_LABELS: Record<EnvironmentKind, string> = {
  "project-default": "Project default",
  "new-worktree": "New worktree",
};

interface MachineOption {
  id: string;
  name: string;
}

export function describePresetEnvironment(
  preset: Pick<Preset, "environmentKind" | "baseBranch" | "machineId">,
  machines: readonly MachineOption[],
): string {
  if (preset.environmentKind !== "new-worktree") {
    return "Project's default workspace";
  }

  const branch = preset.baseBranch ?? "the default branch";

  if (preset.machineId === null) return `New worktree from ${branch}`;

  const machine =
    machines.find((entry) => entry.id === preset.machineId)?.name ??
    preset.machineId;

  return `New worktree from ${branch} on ${machine}`;
}

const DEFAULT_MACHINE_VALUE = "__default-machine__";

export interface PresetDraft {
  name: string;
  providerId: string;
  modelId: string;
  reasoningLevel: ReasoningLevel;
  serviceTier: ExperimentalProviderModelPickerValue["serviceTier"];
  permissionMode: PresetPermissionMode;
  environmentKind: EnvironmentKind;
  baseBranch: string;
  machineId: string;
  instructions: string;
}

const EMPTY_PRESET_DRAFT: PresetDraft = {
  name: "",
  providerId: "",
  modelId: "",
  reasoningLevel: "medium",
  serviceTier: undefined,
  permissionMode: "auto",
  environmentKind: "project-default",
  baseBranch: "",
  machineId: "",
  instructions: "",
};

function presetDraft(preset: Preset): PresetDraft {
  return {
    name: preset.name,
    providerId: preset.providerId,
    modelId: preset.modelId,
    reasoningLevel: preset.reasoningLevel,
    serviceTier: preset.serviceTier ?? undefined,
    permissionMode: preset.permissionMode,
    environmentKind: preset.environmentKind,
    baseBranch: preset.baseBranch ?? "",
    machineId: preset.machineId ?? "",
    instructions: preset.instructions,
  };
}

export function presetFields(draft: PresetDraft) {
  const worktree = draft.environmentKind === "new-worktree";
  const baseBranch = draft.baseBranch.trim();
  const machineId = draft.machineId.trim();

  return {
    name: draft.name.trim(),
    providerId: draft.providerId.trim(),
    modelId: draft.modelId.trim(),
    reasoningLevel: draft.reasoningLevel,
    serviceTier: draft.serviceTier ?? null,
    permissionMode: draft.permissionMode,
    environmentKind: draft.environmentKind,
    baseBranch: worktree && baseBranch !== "" ? baseBranch : null,
    machineId: worktree && machineId !== "" ? machineId : null,
    instructions: draft.instructions,
  };
}

export async function savePresetDraft(
  rpc: TasksRpc,
  editing: Preset | null,
  draft: PresetDraft,
): Promise<Preset> {
  const fields = presetFields(draft);

  if (editing) {
    return (await rpc.call("updatePreset", { presetId: editing.id, ...fields }))
      .preset;
  }

  return (await rpc.call("createPreset", fields)).preset;
}

export function PresetDialog({
  open,
  onOpenChange,
  editing,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: Preset | null;
  onSave?: (draft: PresetDraft) => Promise<void>;
}) {
  const rpc = useTasksRpc();

  const [saveState, setSaveState] = useState<
    | { kind: "editing" }
    | { kind: "saving" }
    | { kind: "failed"; message: string }
  >({ kind: "editing" });

  const saving = saveState.kind === "saving";
  const session = useWorkSession();
  const canManage = session.data?.capabilities.managePresets === true;

  const [draft, setDraft] = useState<PresetDraft>(
    editing ? presetDraft(editing) : EMPTY_PRESET_DRAFT,
  );

  const set = <K extends keyof PresetDraft>(key: K, value: PresetDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const machinesQuery = useTasksQuery(
    async (rpc) => (await rpc.call("listMachines", {})).machines,
    [],
    [],
    { enabled: canManage },
  );

  const machines = machinesQuery.data;

  const canSubmit =
    draft.name.trim() !== "" &&
    draft.providerId.trim() !== "" &&
    draft.modelId.trim() !== "";

  const pickerValue: ExperimentalProviderModelPickerValue = {
    providerId: draft.providerId,
    model: draft.modelId,
    reasoningLevel: draft.reasoningLevel,
    ...(draft.serviceTier === undefined
      ? {}
      : { serviceTier: draft.serviceTier }),
  };

  const pickerRouting =
    draft.environmentKind === "new-worktree" && draft.machineId.trim() !== ""
      ? ({ kind: "host", hostId: draft.machineId.trim() } as const)
      : undefined;

  const submit = async () => {
    if (!canSubmit || saving) return;
    setSaveState({ kind: "saving" });

    try {
      if (onSave) await onSave(draft);
      else await savePresetDraft(rpc, editing, draft);
      onOpenChange(false);
    } catch (reason) {
      setSaveState({ kind: "failed", message: errorMessage(reason) });
    }
  };

  if (!canManage) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit preset" : "New preset"}</DialogTitle>
          <DialogDescription>
            Presets pick the provider, model, and guardrails for dispatched
            threads.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4" inert={saving}>
          <Field label="Name">
            <Input
              autoFocus
              value={draft.name}
              placeholder="e.g. Sonnet · high"
              onChange={(event) => set("name", event.target.value)}
              className="h-8"
            />
          </Field>
          <Field label="Provider, model, and reasoning">
            <ProviderModelPicker
              value={pickerValue}
              onChange={(value) =>
                setDraft((current) => ({
                  ...current,
                  providerId: value.providerId,
                  modelId: value.model,
                  reasoningLevel: value.reasoningLevel,
                  serviceTier: value.serviceTier,
                }))
              }
              {...(pickerRouting === undefined
                ? {}
                : { routing: pickerRouting })}
              excludeInteractiveOnly
              className="h-8 max-w-full"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Permissions">
              <PermissionModePicker
                providerId={draft.providerId}
                value={draft.permissionMode}
                onChange={(value) => set("permissionMode", value)}
                {...(pickerRouting === undefined
                  ? {}
                  : { routing: pickerRouting })}
                align="start"
                className="h-8 max-w-full"
              />
            </Field>
          </div>
          <Field label="Execution environment">
            <Select
              value={draft.environmentKind}
              onValueChange={(value) => {
                const kind = value as EnvironmentKind;
                setDraft((current) => ({
                  ...current,
                  environmentKind: kind,
                  ...(kind === "new-worktree"
                    ? {}
                    : { baseBranch: "", machineId: "" }),
                }));
              }}
            >
              <SelectTrigger aria-label="Execution environment" className="h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRESET_ENVIRONMENT_KINDS.map((kind) => (
                  <SelectItem key={kind} value={kind}>
                    {ENVIRONMENT_LABELS[kind]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {draft.environmentKind === "new-worktree" ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Base branch">
                <Input
                  value={draft.baseBranch}
                  placeholder="project default base — leave empty"
                  aria-label="Base branch"
                  onChange={(event) => set("baseBranch", event.target.value)}
                  className="h-8"
                />
              </Field>
              <Field label="Machine">
                <Select
                  value={
                    draft.machineId === ""
                      ? DEFAULT_MACHINE_VALUE
                      : draft.machineId
                  }
                  onValueChange={(value) =>
                    set(
                      "machineId",
                      value === DEFAULT_MACHINE_VALUE ? "" : value,
                    )
                  }
                >
                  <SelectTrigger aria-label="Machine" className="h-8">
                    <SelectValue
                      placeholder={
                        machines === undefined ? "Loading…" : "Machine"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_MACHINE_VALUE}>
                      Default machine
                    </SelectItem>
                    {(machines ?? []).map((machine) => (
                      <SelectItem key={machine.id} value={machine.id}>
                        {machine.name}
                      </SelectItem>
                    ))}
                    {draft.machineId !== "" &&
                    !(machines ?? []).some(
                      (machine) => machine.id === draft.machineId,
                    ) ? (
                      <SelectItem value={draft.machineId}>
                        {draft.machineId}
                      </SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </Field>
            </div>
          ) : null}
          <Field label="Instructions">
            <Textarea
              value={draft.instructions}
              placeholder="Extra instructions prepended to dispatched threads"
              onChange={(event) => set("instructions", event.target.value)}
              className="min-h-20 text-xs"
            />
          </Field>
        </div>
        {saveState.kind === "failed" ? (
          <p role="alert" className="text-xs text-destructive-text">
            {saveState.message}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={!canSubmit || saving}
            aria-busy={saving}
            onClick={() => void submit()}
          >
            {saving ? "Saving…" : editing ? "Save preset" : "Create preset"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
