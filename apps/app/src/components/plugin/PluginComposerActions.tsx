import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import {
  ComposerControl,
  useComposerToolbar,
} from "@/components/promptbox/ComposerToolbar";
import { useComposerPanel } from "@/components/promptbox/ComposerPanels";
import { getComposerEditorBridge } from "@/lib/composer-editor-registry";
import { memo, useMemo, useState, type ReactNode } from "react";
import type { ComposerPlusMenuItem, ComposerView } from "@omnyo/plugin-sdk";
import { Button } from "@omnyo/shared-ui/button";
import {
  ActionMenuItem,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { appToast } from "@/components/ui/app-toast";
import { COMPOSER_TOOL_BUTTON_CLASS } from "@/components/promptbox/composer-tool-button";
import {
  recordPluginComposerActionUse,
  usePluginComposerActionUsage,
} from "@/lib/plugin-composer-action-usage";
import type {
  ResolvedComposerAction,
  ResolvedComposerPlusMenuItem,
} from "@/lib/plugin-slot-resolvers";
import { useComposerDerivedValue } from "@/lib/plugin-sdk-hooks";
import { useResolvedComposerActions } from "./composer-slot-hooks";
import { PluginIcon } from "./PluginIcon";
import { PluginSlotMount } from "./PluginSlotMount";
import {
  composerScopeIdentity,
  useOptionalPluginComposerStaticView,
} from "./plugin-composer-host";

const PLUGIN_COMPOSER_INLINE_PLUGIN_LIMIT = 3;

type PluginComposerActionContribution = ResolvedComposerAction;

interface PluginComposerActionGroup {
  pluginId: string;
  actions: readonly PluginComposerActionContribution[];
  registrationIndex: number;
}

export type PluginComposerPlusMenuContribution = ResolvedComposerPlusMenuItem;

export interface PluginComposerPlusMenuSelection {
  restoreComposerFocus(): void;
  selectedElement: Element | null;
}

export function ComposerStatusActionsSlot({
  panelTrigger,
  view,
  includePluginContributions = true,
}: {
  panelTrigger?: boolean;
  view?: ComposerView;
  includePluginContributions?: boolean;
}) {
  const providedView = useOptionalPluginComposerStaticView();
  const composerView = view ?? providedView;

  const actions = useResolvedComposerActions(
    includePluginContributions ? (composerView?.scope.kind ?? null) : null,
  );

  const scopeKey =
    composerView === undefined
      ? null
      : composerScopeIdentity(composerView.scope);

  const statusActions = useMemo(
    () =>
      actions.filter(
        ({ action }) =>
          action.experimental_placement === "status" &&
          (panelTrigger === undefined ||
            Boolean(action.experimental_panelTrigger) === panelTrigger),
      ),
    [actions, panelTrigger],
  );

  if (statusActions.length === 0 || scopeKey === null) return null;

  return (
    <PluginComposerStatusActionList
      statusActions={statusActions}
      scopeKey={scopeKey}
    />
  );
}

export function ComposerActionsSlot({
  view,
  children,
  includePluginContributions = true,
  includeStatusActions = true,
}: {
  view?: ComposerView;
  children?: ReactNode;
  includePluginContributions?: boolean;
  includeStatusActions?: boolean;
}) {
  const providedView = useOptionalPluginComposerStaticView();
  const composerView = view ?? providedView;

  const actions = useResolvedComposerActions(
    includePluginContributions ? (composerView?.scope.kind ?? null) : null,
  );

  const scopeKey =
    composerView === undefined
      ? null
      : composerScopeIdentity(composerView.scope);

  return (
    <>
      {actions.length > 0 && scopeKey !== null ? (
        <PluginComposerActionList
          actions={actions}
          scopeKey={scopeKey}
          includeStatusActions={includeStatusActions}
        />
      ) : null}
      {children}
    </>
  );
}

function actionLabel(id: string) {
  return id.charAt(0).toUpperCase() + id.slice(1).replace(/[-_]/g, " ");
}

const PluginComposerStatusActionList = memo(
  function PluginComposerStatusActionList({
    statusActions,
    scopeKey,
  }: {
    statusActions: readonly PluginComposerActionContribution[];
    scopeKey: string;
  }) {
    const panel = useComposerPanel();

    return (
      <>
        {statusActions.map(({ key, pluginId, customizationId, action }) => {
          const isPanel = action.experimental_panelTrigger && panel;

          const content = (
            <div
              key={`${key}/${scopeKey}`}
              data-plugin-composer-status=""
              data-plugin-composer-action-plugin={pluginId}
              className="flex h-8 max-w-full min-w-0 shrink-0 items-center has-[>[data-omnyo-plugin-root]:empty]:hidden"
            >
              <PluginSlotMount
                pluginId={pluginId}
                slotKind="composerAction"
                slotId={`${customizationId}/${action.id}`}
                crashFallback={<></>}
              >
                {isPanel ? (
                  <action.component experimental_panel={panel} />
                ) : (
                  <action.component />
                )}
              </PluginSlotMount>
            </div>
          );

          return isPanel ? (
            content
          ) : (
            <ComposerControl
              fold
              key={`${key}/${scopeKey}`}
              id={key}
              name={actionLabel(action.id)}
            >
              {content}
            </ComposerControl>
          );
        })}
      </>
    );
  },
);

const PluginComposerActionList = memo(function PluginComposerActionList({
  actions,
  scopeKey,
  includeStatusActions,
}: {
  actions: readonly PluginComposerActionContribution[];
  scopeKey: string;
  includeStatusActions: boolean;
}) {
  const usageCounts = usePluginComposerActionUsage();
  const toolbar = useComposerToolbar();

  const statusActions = useMemo(
    () =>
      includeStatusActions
        ? actions.filter(
            ({ action }) => action.experimental_placement === "status",
          )
        : [],
    [actions, includeStatusActions],
  );

  const orderedGroups = useMemo(
    () =>
      orderActionGroups(
        actions.filter(
          ({ action }) => action.experimental_placement !== "status",
        ),
        usageCounts,
      ),
    [actions, usageCounts],
  );

  const [overflowOpen, setOverflowOpen] = useState(false);

  const [openPluginOrder, setOpenPluginOrder] = useState<
    readonly string[] | null
  >(null);

  const presentedGroups = useMemo(
    () =>
      overflowOpen && openPluginOrder !== null
        ? preserveOpenPluginOrder(orderedGroups, openPluginOrder)
        : orderedGroups,
    [openPluginOrder, orderedGroups, overflowOpen],
  );

  const inlineGroups = presentedGroups.slice(
    0,
    PLUGIN_COMPOSER_INLINE_PLUGIN_LIMIT,
  );

  const overflowGroups = presentedGroups.slice(
    PLUGIN_COMPOSER_INLINE_PLUGIN_LIMIT,
  );

  return (
    <>
      {statusActions.length > 0 ? (
        <PluginComposerStatusActionList
          statusActions={statusActions}
          scopeKey={scopeKey}
        />
      ) : null}
      {inlineGroups.map((group) => (
        <PluginComposerActionGroupMount
          key={group.pluginId}
          group={group}
          placement="inline"
          scopeKey={scopeKey}
        />
      ))}
      {toolbar?.arranged ? (
        overflowGroups.map((group) => (
          <PluginComposerActionGroupMount
            key={group.pluginId}
            group={group}
            placement="overflow"
            scopeKey={scopeKey}
          />
        ))
      ) : overflowGroups.length > 0 ? (
        <Popover
          open={overflowOpen}
          onOpenChange={(open) => {
            setOverflowOpen(open);
            setOpenPluginOrder(
              open ? orderedGroups.map((group) => group.pluginId) : null,
            );
          }}
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="More plugin actions"
              className={cn(
                COMPOSER_TOOL_BUTTON_CLASS,
                "data-[state=open]:bg-state-active data-[state=open]:text-foreground",
              )}
            >
              <Icon name="MoreHorizontal" className="size-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            data-plugin-composer-action-overflow=""
            aria-label="More plugin actions"
            align="end"
            side="top"
            sideOffset={FLOATING_PLACEMENT.gap.loose}
            mobileTitle="More plugin actions"
            className="max-h-[min(24rem,calc(100dvh-4rem))] w-max max-w-[min(28rem,calc(100vw-2rem))] overflow-y-auto p-1.5"
          >
            <div className="flex flex-col gap-1">
              {overflowGroups.map((group) => (
                <PluginComposerActionGroupMount
                  key={group.pluginId}
                  group={group}
                  placement="overflow"
                  scopeKey={scopeKey}
                />
              ))}
            </div>
          </PopoverContent>
        </Popover>
      ) : null}
    </>
  );
});

function PluginComposerActionGroupMount({
  group,
  placement,
  scopeKey,
}: {
  group: PluginComposerActionGroup;
  placement: "inline" | "overflow";
  scopeKey: string;
}) {
  const toolbar = useComposerToolbar();

  return (
    <div
      data-plugin-composer-action-plugin={group.pluginId}
      data-plugin-composer-action-placement={placement}
      className={
        placement === "inline" || toolbar?.arranged
          ? "contents"
          : "flex min-w-0 flex-wrap items-center gap-1 rounded-sm px-1 py-0.5"
      }
      onClickCapture={() => recordPluginComposerActionUse(group.pluginId)}
    >
      {group.actions.map(({ key, pluginId, customizationId, action }) => (
        <ComposerControl
          key={`${key}/${scopeKey}`}
          id={key}
          name={actionLabel(action.id)}
          overflow={placement === "overflow"}
        >
          <div
            data-plugin-composer-action=""
            className={cn(
              "flex h-8 max-h-8 min-w-0 max-w-full shrink-0 items-center overflow-hidden has-[>[data-omnyo-plugin-root]:empty]:hidden max-md:h-9 max-md:max-h-9 max-md:pointer-coarse:h-10 max-md:pointer-coarse:max-h-10",
              placement === "inline" &&
                "[&>[data-omnyo-plugin-root]>button]:rounded-md [&>[data-omnyo-plugin-root]>button]:border-transparent",
            )}
          >
            <PluginSlotMount
              pluginId={pluginId}
              slotKind="composerAction"
              slotId={`${customizationId}/${action.id}`}
              crashFallback={<></>}
            >
              <action.component />
            </PluginSlotMount>
          </div>
        </ComposerControl>
      ))}
    </div>
  );
}

function orderActionGroups(
  actions: readonly PluginComposerActionContribution[],
  usageCounts: Readonly<Record<string, number>>,
): PluginComposerActionGroup[] {
  const groupsByPluginId = new Map<string, PluginComposerActionGroup>();
  actions.forEach((action, registrationIndex) => {
    const existing = groupsByPluginId.get(action.pluginId);

    if (existing) {
      groupsByPluginId.set(action.pluginId, {
        ...existing,
        actions: [...existing.actions, action],
      });

      return;
    }

    groupsByPluginId.set(action.pluginId, {
      pluginId: action.pluginId,
      actions: [action],
      registrationIndex,
    });
  });

  return [...groupsByPluginId.values()].sort(
    (left, right) =>
      (usageCounts[right.pluginId] ?? 0) - (usageCounts[left.pluginId] ?? 0) ||
      left.registrationIndex - right.registrationIndex,
  );
}

function preserveOpenPluginOrder(
  groups: readonly PluginComposerActionGroup[],
  pluginOrder: readonly string[],
): PluginComposerActionGroup[] {
  const orderByPluginId = new Map(
    pluginOrder.map((pluginId, index) => [pluginId, index]),
  );

  return [...groups].sort(
    (left, right) =>
      (orderByPluginId.get(left.pluginId) ?? Number.MAX_SAFE_INTEGER) -
        (orderByPluginId.get(right.pluginId) ?? Number.MAX_SAFE_INTEGER) ||
      left.registrationIndex - right.registrationIndex,
  );
}

export function PluginComposerPlusMenuEntry({
  contribution,
  onSelected,
  slotKind = "composerPlusMenuItem",
  surface = "dropdown",
}: {
  contribution: PluginComposerPlusMenuContribution;
  onSelected?(selection: PluginComposerPlusMenuSelection): void;
  slotKind?: "composerPlusMenuItem" | "composerSendMenuItem";
  surface?: ActionMenuSurface;
}) {
  const { key, pluginId, customizationId, item } = contribution;

  return (
    <PluginSlotMount
      key={key}
      pluginId={pluginId}
      slotKind={slotKind}
      slotId={`${customizationId}/${item.id}`}
      crashFallback={<></>}
    >
      <PluginComposerPlusMenuEntryContent
        pluginId={pluginId}
        item={item}
        onSelected={onSelected}
        surface={surface}
      />
    </PluginSlotMount>
  );
}

function PluginComposerPlusMenuEntryContent({
  pluginId,
  item,
  onSelected,
  surface = "dropdown",
}: {
  pluginId: string;
  item: ComposerPlusMenuItem;
  onSelected?(selection: PluginComposerPlusMenuSelection): void;
  surface?: ActionMenuSurface;
}) {
  const { composer, value: disabled } = useComposerDerivedValue((current) =>
    typeof item.disabled === "function"
      ? item.disabled(current)
      : item.disabled,
  );

  const run = async () => {
    try {
      await item.run({ composer });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `[plugin:${pluginId}] composer plus-menu item "${item.id}" failed: ${message}`,
        error,
      );
      appToast.error(`Plugin action failed`, { description: message });
    }
  };

  return (
    <ActionMenuItem
      surface={surface}
      disabled={disabled}
      onSelect={() => {
        onSelected?.({
          restoreComposerFocus: () => {
            if (!getComposerEditorBridge(composer.key)?.isPopupOpen())
              composer.focus();
          },
          selectedElement: document.activeElement,
        });
        void run();
      }}
    >
      {item.icon ? (
        <Icon name={item.icon} className="size-4 shrink-0" aria-hidden="true" />
      ) : (
        <PluginIcon pluginId={pluginId} icon={null} />
      )}
      {item.label}
    </ActionMenuItem>
  );
}
