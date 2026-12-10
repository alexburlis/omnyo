import { memo, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import type {
  ExperimentalProjectSidebarGroup,
  ExperimentalProjectSidebarItem,
  PluginSidebarProject,
} from "@omnyo/plugin-sdk";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import {
  usePluginSlots,
  type ExperimentalProjectSidebarItemsSlot,
} from "./plugin-slots";
import { useSidebarThreads } from "./plugin-sidebar-hooks";
import { useSidebarContentPathname } from "@/components/sidebar/sidebarScope";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";

const callback = <T,>() => z.custom<T>((value) => typeof value === "function");

const itemSchema: z.ZodType<ExperimentalProjectSidebarItem> = z.lazy(() =>
  z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    icon: z.string().min(1),
    href: z
      .string()
      .startsWith("/")
      .refine((value) => !value.startsWith("//")),
    threadId: z.string().min(1).optional(),
    experimental_claimedThreadIds: z.array(z.string().min(1)).optional(),
    experimental_clickToToggle: z.boolean().optional(),
    experimental_defaultCollapsed: z.boolean().optional(),
    experimental_presentation: z.enum(["default", "coworker"]).optional(),
    experimental_subtitle: z.string().optional(),
    experimental_presence: z
      .enum([
        "running",
        "watching",
        "warning",
        "attention",
        "error",
        "paused",
        "idle",
      ])
      .optional(),
    experimental_summaryBadges: z
      .array(
        z.object({
          count: z.number().int().positive(),
          tone: z.enum(["success", "warning", "error"]),
          label: z.string().min(1),
        }),
      )
      .optional(),
    experimental_rowState: z
      .enum(["checkoff", "needs-input", "running", "done"])
      .optional(),
    experimental_completedAt: z.number().int().nonnegative().optional(),
    experimental_finishedChildren: z.array(itemSchema).optional(),
    experimental_badge: z
      .object({
        label: z.string().min(1),
        tone: z.enum(["neutral", "info", "warning", "error", "success"]),
      })
      .optional(),
    experimental_inboxScope: z.enum(["projects-only", "group"]).optional(),
    status: z.object({ icon: z.string(), label: z.string() }).optional(),
    indicator: z
      .enum([
        "input-welcome",
        "callback-waiting",
        "dependency-failed",
        "unread-error",
        "waiting-for-input",
        "working-draft",
        "runtime",
        "draft",
        "ready-to-archive",
        "external",
        "open",
      ])
      .optional(),
    count: z.number().int().nonnegative().optional(),
    unread: z.boolean().optional(),
    children: z.array(itemSchema).optional(),
    onRename:
      callback<
        NonNullable<ExperimentalProjectSidebarItem["onRename"]>
      >().optional(),
    onReorder:
      callback<
        NonNullable<ExperimentalProjectSidebarItem["onReorder"]>
      >().optional(),
    onDrop:
      callback<
        NonNullable<ExperimentalProjectSidebarItem["onDrop"]>
      >().optional(),
    menuItems: z
      .array(
        z.object({
          id: z.string().min(1),
          label: z.string().min(1),
          icon: z.string().optional(),
          destructive: z.boolean().optional(),
          run: callback<() => void | Promise<void>>(),
        }),
      )
      .optional(),
  }),
);

const groupsSchema = z
  .array(z.object({ projectId: z.string(), items: z.array(itemSchema) }))
  .superRefine((groups, context) => {
    const projects = new Set<string>();

    for (const group of groups) {
      if (projects.has(group.projectId))
        context.addIssue({
          code: "custom",
          message: "Duplicate project sidebar group",
        });
      projects.add(group.projectId);
      const ids = new Set<string>();

      function visit(items: readonly ExperimentalProjectSidebarItem[]) {
        for (const item of items) {
          if (ids.has(item.id))
            context.addIssue({
              code: "custom",
              message: "Duplicate project sidebar item",
            });
          ids.add(item.id);

          if (item.children) visit(item.children);

          if (item.experimental_finishedChildren)
            visit(item.experimental_finishedChildren);
        }
      }

      visit(group.items);
    }
  });

const collected = new Map<string, readonly ExperimentalProjectSidebarGroup[]>();

const listeners = new Set<() => void>();

let snapshot: readonly ExperimentalProjectSidebarGroup[] = [];

function publish() {
  snapshot = [...collected.values()].flat();

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function hrefPathname(href: string): string {
  return href.split(/[?#]/, 1)[0]!.replace(/\/+$/, "");
}

/**
 * Marks the one item that stands for the open page: the item for the open
 * chat, else the deepest item whose address the current one starts with.
 * When several items tie, the one the others are nested under wins; unrelated
 * items that share an address mark none of them, so the row above (the one
 * they all belong to) stays the selected one.
 */
export function markSelectedProjectSidebarItem(
  groups: readonly ExperimentalProjectSidebarGroup[],
  pathname: string,
): readonly ExperimentalProjectSidebarGroup[] {
  const content = paneContentForPathname(pathname);
  const threadId = content?.kind === "thread" ? content.threadId : null;
  const current = hrefPathname(pathname);
  const matches = new Map<number, ExperimentalProjectSidebarItem[]>();

  const ancestorsOf = new Map<
    ExperimentalProjectSidebarItem,
    readonly ExperimentalProjectSidebarItem[]
  >();

  function visit(
    items: readonly ExperimentalProjectSidebarItem[],
    depth: number,
    ancestors: readonly ExperimentalProjectSidebarItem[],
  ) {
    for (const item of items) {
      const href = hrefPathname(item.href);

      const score =
        threadId !== null
          ? item.threadId === threadId
            ? depth
            : null
          : href.length > 0 &&
              (current === href || current.startsWith(`${href}/`))
            ? href.length
            : null;

      if (score !== null) {
        matches.set(score, [...(matches.get(score) ?? []), item]);
        ancestorsOf.set(item, ancestors);
      }

      if (item.children) visit(item.children, depth + 1, [...ancestors, item]);
    }
  }

  for (const group of groups) visit(group.items, 0, []);

  const selected =
    [...matches.entries()]
      .sort(([left], [right]) => right - left)
      .map(
        ([, items]) =>
          items.find((candidate) =>
            items.every(
              (other) =>
                other === candidate ||
                ancestorsOf.get(other)?.includes(candidate) === true,
            ),
          ) ?? null,
      )
      .find((item) => item !== null) ?? null;

  if (selected === null) return groups;

  function mark(
    items: readonly ExperimentalProjectSidebarItem[],
  ): readonly ExperimentalProjectSidebarItem[] {
    let changed = false;

    const next = items.map((item) => {
      if (item === selected) {
        changed = true;

        return { ...item, experimental_selected: true };
      }

      if (!item.children) return item;

      const children = mark(item.children);

      if (children === item.children) return item;
      changed = true;

      return { ...item, children: [...children] };
    });

    return changed ? next : items;
  }

  return groups.map((group) => {
    const items = mark(group.items);

    return items === group.items ? group : { ...group, items: [...items] };
  });
}

export function useProjectSidebarItems() {
  const groups = useSyncExternalStore(subscribe, () => snapshot);
  const pathname = useSidebarContentPathname();

  return useMemo(
    () => markSelectedProjectSidebarItem(groups, pathname),
    [groups, pathname],
  );
}

function areArraysEqual<T>(
  left: readonly T[] | undefined,
  right: readonly T[] | undefined,
  equal: (a: T, b: T) => boolean,
): boolean {
  if (left === right) return true;

  if (left === undefined || right === undefined || left.length !== right.length)
    return false;

  for (let index = 0; index < left.length; index += 1) {
    if (!equal(left[index]!, right[index]!)) return false;
  }

  return true;
}

function areSidebarItemsEqual(
  left: ExperimentalProjectSidebarItem,
  right: ExperimentalProjectSidebarItem,
): boolean {
  return (
    left === right ||
    (left.id === right.id &&
      left.label === right.label &&
      left.icon === right.icon &&
      left.href === right.href &&
      left.threadId === right.threadId &&
      left.experimental_clickToToggle === right.experimental_clickToToggle &&
      left.experimental_defaultCollapsed ===
        right.experimental_defaultCollapsed &&
      left.experimental_presentation === right.experimental_presentation &&
      left.experimental_subtitle === right.experimental_subtitle &&
      left.experimental_presence === right.experimental_presence &&
      left.experimental_rowState === right.experimental_rowState &&
      left.experimental_completedAt === right.experimental_completedAt &&
      left.experimental_inboxScope === right.experimental_inboxScope &&
      left.indicator === right.indicator &&
      left.count === right.count &&
      left.unread === right.unread &&
      left.onRename === right.onRename &&
      left.onReorder === right.onReorder &&
      left.onDrop === right.onDrop &&
      left.status?.icon === right.status?.icon &&
      left.status?.label === right.status?.label &&
      left.experimental_badge?.label === right.experimental_badge?.label &&
      left.experimental_badge?.tone === right.experimental_badge?.tone &&
      areArraysEqual(
        left.experimental_claimedThreadIds,
        right.experimental_claimedThreadIds,
        (a, b) => a === b,
      ) &&
      areArraysEqual(
        left.experimental_summaryBadges,
        right.experimental_summaryBadges,
        (a, b) =>
          a.count === b.count && a.tone === b.tone && a.label === b.label,
      ) &&
      areArraysEqual(
        left.menuItems,
        right.menuItems,
        (a, b) =>
          a.id === b.id &&
          a.label === b.label &&
          a.icon === b.icon &&
          a.destructive === b.destructive &&
          a.run === b.run,
      ) &&
      areArraysEqual(left.children, right.children, areSidebarItemsEqual) &&
      areArraysEqual(
        left.experimental_finishedChildren,
        right.experimental_finishedChildren,
        areSidebarItemsEqual,
      ))
  );
}

function areSidebarGroupsEqual(
  left: readonly ExperimentalProjectSidebarGroup[] | undefined,
  right: readonly ExperimentalProjectSidebarGroup[],
): boolean {
  return areArraysEqual(
    left,
    right,
    (a, b) =>
      a.projectId === b.projectId &&
      a.key === b.key &&
      areArraysEqual(a.items, b.items, areSidebarItemsEqual),
  );
}

const Collector = memo(function Collector({
  slot,
  projects,
}: {
  slot: ExperimentalProjectSidebarItemsSlot;
  projects: readonly PluginSidebarProject[];
}) {
  const rawGroups = slot.useItems({ projects });
  const groups = useMemo(() => groupsSchema.parse(rawGroups), [rawGroups]);
  const key = `${slot.pluginId}/${slot.id}`;

  const normalizedGroups = useMemo(() => {
    const allowedProjects = new Set(projects.map((project) => project.id));

    return groups
      .filter((group) => allowedProjects.has(group.projectId))
      .map((group) => ({ ...group, key: `${key}/${group.projectId}` }));
  }, [groups, key, projects]);

  useLayoutEffect(() => {
    if (areSidebarGroupsEqual(collected.get(key), normalizedGroups)) {
      return;
    }

    collected.set(key, normalizedGroups);
    publish();
  }, [key, normalizedGroups]);

  useLayoutEffect(
    () => () => {
      if (collected.delete(key)) {
        publish();
      }
    },
    [key],
  );

  return null;
});

export function ProjectSidebarItemsCollectors() {
  const { projects } = useSidebarThreads();
  const { projectSidebarItems } = usePluginSlots();

  return projectSidebarItems.map((slot) => (
    <PluginSlotMount
      key={`${slot.pluginId}/${slot.id}/${slot.generation}`}
      pluginId={slot.pluginId}
      slotKind="projectSidebarItems"
      slotId={slot.id}
      pendingFallback={null}
    >
      <Collector slot={slot} projects={projects} />
    </PluginSlotMount>
  ));
}
