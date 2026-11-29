import { Fragment } from "react";
import type { AvailableModel, ThreadSessionOption } from "@omnyo/domain";
import type { ThreadTimelineSessionOption } from "@omnyo/server-contract";
import type { ModelPickerOption } from "./model-picker-option";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { LIST_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
  OPTION_MENU_CONTENT_CLASS_NAME,
  OPTION_MUTED_CLASS_NAME,
  OPTION_TRIGGER_CONTENT_CLASS_NAME,
} from "@omnyo/shared-ui/option-display";
import { usePickerModal } from "./use-picker-modal";

const SESSION_OPTIONS_MENU_LABEL = "Agent options";

const SESSION_OPTION_MODE_CATEGORY = "mode";

const SESSION_OPTION_ORCHESTRATOR_CATEGORY = "orchestrator";

const ANTIGRAVITY_ORCHESTRATOR_EFFORT_MODEL_OPTION_IDS: Readonly<
  Record<string, string>
> = {
  antigravity_orchestrator_planner_effort: "antigravity_orchestrator_planner",
  antigravity_orchestrator_executor_effort: "antigravity_orchestrator_executor",
};

export type SessionOptionChoice = string | boolean;

export type SessionOptionChoices = Readonly<
  Record<string, SessionOptionChoice>
>;

interface SessionOptionMenuItem {
  key: string;
  label: string;
  description: string | null;
  value: SessionOptionChoice;
  selected: boolean;
}

export interface SessionOptionMenuSection {
  id: string;
  label: string;
  description: string | null;
  category: string | null;
  appliesOnNextTurn: boolean;
  selectedLabel: string;
  items: SessionOptionMenuItem[];
}

export function buildSessionOptionMenuSections(
  options: readonly ThreadTimelineSessionOption[],
  choices: SessionOptionChoices,
): SessionOptionMenuSection[] {
  return options.map((option) => {
    const chosen = Object.hasOwn(choices, option.id)
      ? choices[option.id]
      : undefined;

    const effective = chosen ?? option.pendingValue ?? option.value;

    const items: SessionOptionMenuItem[] =
      option.type === "boolean"
        ? [
            { key: "true", label: "On", description: null, value: true },
            { key: "false", label: "Off", description: null, value: false },
          ].map((item) => ({ ...item, selected: item.value === effective }))
        : option.values.map((value) => ({
            key: value.id,
            label: value.label,
            description: value.description,
            value: value.id,
            selected: value.id === effective,
          }));

    return {
      id: option.id,
      label: option.label,
      description: option.description,
      category: option.category,
      appliesOnNextTurn: effective !== option.value,
      selectedLabel:
        items.find((item) => item.selected)?.label ?? String(effective),
      items,
    };
  });
}

export function sessionOptionViewSelections(
  options: readonly ThreadTimelineSessionOption[],
  choices: SessionOptionChoices,
): Record<string, SessionOptionChoice> {
  const selections: Record<string, SessionOptionChoice> = {};

  for (const option of options) {
    selections[option.id] =
      (Object.hasOwn(choices, option.id) ? choices[option.id] : undefined) ??
      option.pendingValue ??
      option.value;
  }

  return selections;
}

export function splitSessionOptionsByPlacement(
  options: readonly ThreadTimelineSessionOption[],
  placementOptions?: { excludeMode?: boolean | undefined },
): {
  footer: ThreadTimelineSessionOption[];
  picker: ThreadTimelineSessionOption[];
} {
  return {
    footer:
      placementOptions?.excludeMode === true
        ? []
        : options.filter(
            (option) => option.category === SESSION_OPTION_MODE_CATEGORY,
          ),
    picker: options.filter(
      (option) => option.category !== SESSION_OPTION_MODE_CATEGORY,
    ),
  };
}

function pickAllowedEffortFallback(
  values: ReadonlyArray<{ id: string }>,
  preferredDefault: string | undefined,
): string {
  if (
    preferredDefault !== undefined &&
    values.some((candidate) => candidate.id === preferredDefault)
  ) {
    return preferredDefault;
  }

  for (const preferred of ["high", "medium"] as const) {
    if (values.some((candidate) => candidate.id === preferred)) {
      return preferred;
    }
  }

  return values.at(-1)!.id;
}

/**
 * Filter orchestrator session options to the active model and constrain
 * paired planner/executor effort values to the chosen model's supported levels.
 */
export function resolveScopedPickerSessionOptions(args: {
  options: readonly ThreadTimelineSessionOption[];
  activeModel: AvailableModel | undefined;
  modelOptions: readonly ModelPickerOption[];
  choices: SessionOptionChoices;
}): {
  options: ThreadTimelineSessionOption[];
  choices: SessionOptionChoices;
} {
  const activeOptionIds = new Set(
    args.activeModel?.sessionOptions?.map((option) => option.id) ?? [],
  );

  const visibleOptions = args.options.filter(
    (option) =>
      option.category !== SESSION_OPTION_ORCHESTRATOR_CATEGORY ||
      activeOptionIds.has(option.id),
  );

  const selectedStringById = new Map<string, string>();

  for (const option of visibleOptions) {
    const choice = Object.hasOwn(args.choices, option.id)
      ? args.choices[option.id]
      : undefined;

    const effective = choice ?? option.pendingValue ?? option.value;

    if (typeof effective === "string") {
      selectedStringById.set(option.id, effective);
    }
  }

  const normalizedChoices: Record<string, SessionOptionChoice> = {
    ...args.choices,
  };

  const scopedOptions = visibleOptions.map((option) => {
    if (option.type !== "select") {
      return option;
    }

    const pairedModelOptionId =
      ANTIGRAVITY_ORCHESTRATOR_EFFORT_MODEL_OPTION_IDS[option.id];

    if (pairedModelOptionId === undefined) {
      return option;
    }

    const pairedModelId = selectedStringById.get(pairedModelOptionId);

    const pairedModel =
      pairedModelId === undefined
        ? undefined
        : args.modelOptions.find(
            (candidate) => candidate.value === pairedModelId,
          );

    if (!pairedModel || pairedModel.reasoningOptions.length === 0) {
      return option;
    }

    const allowedEffortIds = new Set<string>(
      pairedModel.reasoningOptions.map((effort) => effort.value),
    );

    const filteredValues = option.values.filter((value) =>
      allowedEffortIds.has(value.id),
    );

    if (filteredValues.length === 0) {
      return option;
    }

    const currentValue = selectedStringById.get(option.id) ?? option.value;

    if (filteredValues.some((value) => value.id === currentValue)) {
      return {
        ...option,
        values: filteredValues,
      };
    }

    const fallback = pickAllowedEffortFallback(
      filteredValues,
      pairedModel.defaultReasoningLevel,
    );

    if (Object.hasOwn(normalizedChoices, option.id)) {
      normalizedChoices[option.id] = fallback;
    }

    return {
      ...option,
      value: fallback,
      pendingValue: null,
      values: filteredValues,
    };
  });

  return {
    options: scopedOptions,
    choices: normalizedChoices,
  };
}

export function declaredSessionOptionViews(
  declared: readonly ThreadSessionOption[],
  selections: SessionOptionChoices,
  activeModelOptions: readonly ThreadSessionOption[],
): ThreadTimelineSessionOption[] {
  return declared.map((option) => {
    const active = activeModelOptions.find(
      (candidate) => candidate.id === option.id,
    );

    const base = {
      id: option.id,
      label: option.label,
      description: option.description ?? null,
      category: option.category ?? null,
      pendingValue: null,
    };

    const selected = Object.hasOwn(selections, option.id)
      ? selections[option.id]
      : undefined;

    return option.type === "boolean"
      ? {
          ...base,
          type: "boolean",
          value:
            typeof selected === "boolean"
              ? selected
              : active?.type === "boolean"
                ? active.value
                : option.value,
        }
      : {
          ...base,
          type: "select",
          value:
            typeof selected === "string"
              ? selected
              : active?.type === "select"
                ? active.value
                : option.value,
          values: option.values.map((value) => ({
            id: value.id,
            label: value.label,
            description: value.description ?? null,
            group: value.group ?? null,
          })),
        };
  });
}

export function sessionOptionsTriggerLabel(
  sections: readonly SessionOptionMenuSection[],
): string {
  const mode = sections.find(
    (section) => section.category === SESSION_OPTION_MODE_CATEGORY,
  );

  if (mode !== undefined) {
    return mode.selectedLabel;
  }

  const only = sections.length === 1 ? sections[0] : undefined;

  return only === undefined
    ? "Options"
    : `${only.label}: ${only.selectedLabel}`;
}

interface SessionOptionsMenuProps {
  options: readonly ThreadTimelineSessionOption[];
  choices: SessionOptionChoices;
  onChange: (optionId: string, value: SessionOptionChoice) => void;
  disabled?: boolean;
}

export function SessionOptionsMenu({
  options,
  choices,
  onChange,
  disabled,
}: SessionOptionsMenuProps) {
  const { modal, modalHostRef } = usePickerModal();

  if (options.length === 0) {
    return null;
  }

  const sections = buildSessionOptionMenuSections(options, choices);
  const triggerLabel = sessionOptionsTriggerLabel(sections);

  const trigger = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={SESSION_OPTIONS_MENU_LABEL}
      disabled={disabled}
      className={cn(
        OPTION_BASE_CLASS_NAME,
        OPTION_INTERACTIVE_CLASS_NAME,
        OPTION_MUTED_CLASS_NAME,
        disabled && "cursor-default disabled:opacity-100",
      )}
    >
      <span
        className={OPTION_TRIGGER_CONTENT_CLASS_NAME}
        title={sections
          .map((section) => `${section.label}: ${section.selectedLabel}`)
          .join(", ")}
      >
        <span className="min-w-0 truncate">{triggerLabel}</span>
      </span>
      {disabled ? null : (
        <Icon
          name="ChevronDown"
          className="size-3.5 shrink-0 text-subtle-foreground/75"
        />
      )}
    </Button>
  );

  if (disabled) {
    return trigger;
  }

  return (
    <DropdownMenu modal={modal}>
      <DropdownMenuTrigger ref={modalHostRef} asChild>
        {trigger}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={OPTION_MENU_CONTENT_CLASS_NAME}
        mobileTitle={SESSION_OPTIONS_MENU_LABEL}
      >
        {sections.map((section) => (
          <Fragment key={section.id}>
            <DropdownMenuLabel title={section.description ?? undefined}>
              {section.label}
              {section.appliesOnNextTurn ? (
                <span className="ml-1.5 font-normal text-muted-foreground">
                  from the next turn
                </span>
              ) : null}
            </DropdownMenuLabel>
            {section.items.map((item) => (
              <DropdownMenuItem
                key={item.key}
                onSelect={() => onChange(section.id, item.value)}
                className={cn(
                  "flex items-start justify-between gap-3 whitespace-normal",
                  LIST_HOVER_TRANSITION,
                )}
              >
                <span className="min-w-0 flex-1">
                  <span
                    className="block whitespace-normal break-words font-medium"
                    title={item.label}
                  >
                    {item.label}
                  </span>
                  {item.description ? (
                    <span className="mt-0.5 block whitespace-normal break-words text-xs leading-snug text-muted-foreground">
                      {item.description}
                    </span>
                  ) : null}
                </span>
                <Icon
                  name="Check"
                  className={cn(
                    COARSE_POINTER_ICON_SIZE_CLASS,
                    "shrink-0",
                    item.selected ? "opacity-100" : "opacity-0",
                  )}
                />
              </DropdownMenuItem>
            ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
