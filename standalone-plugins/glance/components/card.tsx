import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_usePluginId,
  experimental_useThreadActions,
  Markdown,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import { Button, buttonVariants } from "@omnyo/shared-ui/button";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ResourceContextMenu, type ResourceOverflowMenuItem } from "@omnyo/shared-ui/resource-list";
import type { Card, CardDiff, ProofLink } from "../contract";
import { readGlanceExpansion, writeGlanceExpansion } from "../lib/expansion-storage";
import { useChatCard, useMarkSeen, type WorkSummary } from "./chat-card";
import {
  changedFields,
  deliverableIconName,
  isWideFactValue,
  resolveGlanceDisplay,
  type GlanceDisplay,
} from "./glance-model";
import type { CardPresentation } from "./presentation";
import { ProjectImagePreview } from "./project-image";
import type { Readiness } from "./readiness";
import {
  GLANCE_PHASES,
  GlancePhaseMeter,
  GlanceStatusMark,
  nextLines,
  phaseLabels,
  readyLabel,
  StatusChip,
  StaleStatus,
  toneClasses,
} from "./shared";
import { StatusBanner } from "./status-banner";

interface ProofRowProps {
  entry: Card["proof"][number];
  link: ProofLink | undefined;
}

interface ProofStyle {
  label: string;
  pillClass: string;
  explain: string;
}

const proofStyles: Record<Card["proof"][number]["kind"], ProofStyle> = {
  reproduced: {
    label: "Reproduced",
    pillClass: "bg-success/12 text-success-foreground",
    explain: "Seen directly by running it",
  },
  inspected: {
    label: "Inspected",
    pillClass: "bg-timeline-accent/12 text-timeline-accent",
    explain: "Established by reading the code",
  },
  hypothesis: {
    label: "Hypothesis",
    pillClass: "border border-dashed border-border text-muted-foreground",
    explain: "Not proven yet",
  },
};

function ProofRow({ entry, link }: ProofRowProps) {
  const style = proofStyles[entry.kind];
  const command = link?.linked && link.command !== null ? link.command : entry.command;

  const proofItems: ResourceOverflowMenuItem[] = [
    {
      label: "Copy claim",
      icon: "Copy",
      onSelect: () => void experimental_copyToClipboard({ text: entry.claim }),
    },
    ...(command !== undefined
      ? [
          {
            label: "Copy command",
            icon: "Copy" as const,
            onSelect: () => void experimental_copyToClipboard({ text: command }),
          },
        ]
      : []),
    ...(entry.ref !== undefined
      ? [
          {
            label: "Copy reference",
            icon: "Copy" as const,
            onSelect: () => {
              if (entry.ref !== undefined) void experimental_copyToClipboard({ text: entry.ref });
            },
          },
        ]
      : []),
  ];

  const hasDetail = command !== undefined || link?.linked === true || entry.ref !== undefined;

  return (
    <ResourceContextMenu
      label="Evidence item"
      items={proofItems}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target, "summary, pre")}
    >
      <li className="flex items-start gap-2 py-1">
        <span
          title={style.explain}
          className={`inline-flex h-[18px] w-[4.75rem] shrink-0 items-center justify-center rounded-full text-2xs font-medium ${style.pillClass}`}
        >
          {style.label}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-xs leading-snug text-foreground">{entry.claim}</p>
          {hasDetail ? (
            <details className="group mt-0.5">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md py-0.5 text-left text-2xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                {command !== undefined ? (
                  <code className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
                    {`$ ${command}`}
                  </code>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
                    {entry.ref ?? "Command details"}
                  </span>
                )}
                {link?.linked && link.exitCode !== null ? (
                  link.exitCode === 0 ? (
                    <Icon
                      name="Check"
                      className="size-3 shrink-0 text-success"
                      aria-hidden="true"
                    />
                  ) : (
                    <span className="shrink-0 font-mono text-2xs tabular-nums text-destructive-text">
                      {`✕ ${link.exitCode}`}
                    </span>
                  )
                ) : null}
              </summary>
              <div className="mt-1.5 space-y-1.5">
                {link?.linked ? (
                  <>
                    <p
                      className={
                        link.exitCode !== null && link.exitCode !== 0
                          ? "text-2xs text-destructive-text"
                          : "text-2xs text-muted-foreground"
                      }
                    >
                      {`Event ${link.eventSeq}`}
                      {link.status === null ? "" : ` · ${link.status}`}
                      {link.exitCode === null ? "" : ` · Exit ${link.exitCode}`}
                    </p>
                    {link.command === null ? null : (
                      <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-surface-recessed px-2 py-1.5 font-mono text-2xs text-foreground">
                        {link.command}
                      </pre>
                    )}
                    {link.cwd === null ? null : (
                      <p className="truncate text-2xs text-subtle-foreground">{link.cwd}</p>
                    )}
                    {link.excerptUnavailable ? (
                      <p className="text-2xs text-muted-foreground">Output excerpt unavailable.</p>
                    ) : link.excerpt === null || link.excerpt === "" ? (
                      <p className="text-2xs text-muted-foreground">No text output.</p>
                    ) : (
                      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-recessed px-2 py-1.5 font-mono text-2xs leading-relaxed text-readback-foreground">
                        {link.excerpt}
                      </pre>
                    )}
                  </>
                ) : (
                  <>
                    <p className="text-2xs text-muted-foreground">Not linked</p>
                    {entry.command === undefined ? null : (
                      <pre className="whitespace-pre-wrap break-words rounded-md bg-surface-recessed px-2 py-1.5 font-mono text-2xs text-foreground">
                        {entry.command}
                      </pre>
                    )}
                  </>
                )}
                {entry.ref === undefined ? null : (
                  <p className="break-words text-2xs text-subtle-foreground">{entry.ref}</p>
                )}
              </div>
            </details>
          ) : null}
        </div>
      </li>
    </ResourceContextMenu>
  );
}

function escapeLinkTitle(title: string) {
  return title.replace(/[\\[\]]/gu, "\\$&");
}

function SectionLabel({
  label,
  count,
  changed,
}: {
  label: string;
  count?: number;
  changed?: boolean;
}) {
  return (
    <h3 className="flex items-center gap-1.5 text-caption font-medium text-subtle-foreground">
      <span>{label}</span>
      {count === undefined ? null : <span className="tabular-nums">{count}</span>}
      {changed ? (
        <span aria-hidden="true" className="size-1.5 rounded-full bg-timeline-accent" />
      ) : null}
    </h3>
  );
}

function CardFacts({ facts, changed }: { facts: Card["facts"]; changed: boolean }) {
  if (facts.length === 0) return null;

  return (
    <section className="space-y-1.5">
      <SectionLabel label="Facts" count={facts.length} changed={changed} />
      <dl
        className="grid grid-cols-2 grid-flow-row-dense gap-1.5 @[30rem]:grid-cols-4"
        aria-label="Facts"
      >
        {facts.map((fact) => {
          const wide = isWideFactValue(fact.value);

          return (
            <div
              key={fact.label}
              data-wide={wide || undefined}
              className="min-w-0 rounded-lg bg-surface-recessed px-2.5 py-2 data-[wide]:col-span-2"
            >
              <dd
                className={`${wide ? "line-clamp-2 break-words text-xs font-medium" : "truncate text-sm font-semibold tabular-nums"} ${toneClasses[fact.tone]}`}
              >
                {fact.value}
              </dd>
              <dt className="truncate text-caption text-muted-foreground">{fact.label}</dt>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function CardDeliverables({
  deliverables,
  changed,
}: {
  deliverables: Card["deliverables"];
  changed: boolean;
}) {
  if (deliverables.length === 0) return null;

  return (
    <section className="space-y-1" aria-label="Deliverables">
      <SectionLabel label="Deliverables" count={deliverables.length} changed={changed} />
      <ul className="space-y-1">
        {deliverables.map((deliverable) => (
          <li key={`${deliverable.title}:${deliverable.href}`}>
            <ResourceContextMenu
              label={deliverable.title}
              items={[
                {
                  label: "Copy target",
                  icon: "Copy",
                  onSelect: () => void experimental_copyToClipboard({ text: deliverable.href }),
                },
              ]}
              shouldOpen={(event) => isContainerContextMenuTarget(event.target, "a, button")}
            >
              <div className="min-w-0 space-y-1.5">
                <div className="group -mx-2 flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-state-hover active:bg-state-active">
                  <span className="grid size-8 shrink-0 place-items-center rounded-md bg-surface-recessed">
                    <Icon
                      name={deliverableIconName(deliverable.href)}
                      className="size-4 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <Markdown
                      content={`[${escapeLinkTitle(deliverable.title)}](<${deliverable.href}>)`}
                      className="min-w-0 truncate text-xs font-medium text-foreground [&>p]:m-0 [&>p]:truncate [&_a]:text-foreground [&_a]:no-underline [&_a]:hover:underline"
                    />
                    {deliverable.meta === undefined ? null : (
                      <p className="truncate text-caption text-muted-foreground">
                        {deliverable.meta}
                      </p>
                    )}
                  </div>
                  <Icon
                    name="ArrowUpRight"
                    className="size-3 shrink-0 text-subtle-foreground opacity-0 transition-opacity duration-(--motion-duration-fast) group-hover:opacity-100 pointer-coarse:opacity-60"
                    aria-hidden="true"
                  />
                </div>
                {deliverable.preview === undefined ? null : (
                  <ProjectImagePreview
                    key={`${deliverable.preview.projectId}:${deliverable.preview.path}`}
                    image={deliverable.preview}
                    title={deliverable.title}
                  />
                )}
              </div>
            </ResourceContextMenu>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CardEvidence({
  proof,
  proofs,
  changed,
}: {
  proof: Card["proof"];
  proofs: ProofLink[];
  changed: boolean;
}) {
  if (proof.length === 0) return null;

  return (
    <section className="space-y-1" aria-label="Evidence">
      <SectionLabel label="Evidence" count={proof.length} changed={changed} />
      <ul className="divide-y divide-border-hairline">
        {proof.map((entry, index) => (
          <ProofRow key={index} entry={entry} link={proofs.find((link) => link.index === index)} />
        ))}
      </ul>
    </section>
  );
}

function focusPrimaryComposer() {
  const input = document.querySelector(
    "[data-app-composer-role='primary'] textarea, [data-app-composer-role='primary'] [contenteditable='true']",
  );

  if (input instanceof HTMLElement) input.focus();
}

export function LastLoaded({ current, loading }: { current: boolean; loading: boolean }) {
  if (current) return null;

  return (
    <p role="status" className="sr-only">
      {loading
        ? "Last loaded card · checking for updates…"
        : "Last loaded card · latest version unavailable"}
    </p>
  );
}

interface CardAlertProps {
  error: string | null;
  seenError: boolean;
  refresh: () => void;
  className: string;
}

export function CardAlert({ error, seenError, refresh, className }: CardAlertProps) {
  if (error === null && !seenError) return null;

  return (
    <div
      role="alert"
      className={`flex min-w-0 items-center gap-2 text-xs text-destructive-text ${className}`}
    >
      <Icon name="AlertCircle" className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">{error ?? "Glance could not save your read position."}</span>
      <Button variant="soft" size="xs" onClick={refresh}>
        Retry
      </Button>
    </div>
  );
}

type ActionState = { kind: "idle" } | { kind: "submitting" } | { kind: "failed"; error: string };

type ArchiveState = { kind: "idle" } | { kind: "archiving" };

export function NotReadyButton({
  thread,
  compact = false,
  quiet = false,
}: {
  thread: PluginSidebarThread;
  compact?: boolean;
  quiet?: boolean;
}) {
  const [state, setState] = useState<ActionState>({ kind: "idle" });
  const pending = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const action = experimental_useThreadActions(
    {
      ...thread,
      shelvedAt: thread.experimental_shelvedAt,
      environment: thread.environment?.id
        ? { id: thread.environment.id, path: thread.environment.path }
        : null,
    },
    { keys: ["glance/not-ready"] },
  )[0]?.action;

  if (action === undefined) return null;

  const busy = state.kind === "submitting";

  return (
    <span className="inline-flex min-w-0 flex-col items-end gap-1">
      <button
        type="button"
        disabled={busy}
        aria-label="Not ready to archive"
        title={
          compact || quiet
            ? "Not ready: hide this suggestion until the chat gets new input"
            : undefined
        }
        onClick={() => {
          if (pending.current) return;
          pending.current = true;
          setState({ kind: "submitting" });

          void action
            .run()
            .then(
              () => {
                if (mounted.current) setState({ kind: "idle" });
              },
              () => {
                if (mounted.current)
                  setState({
                    kind: "failed",
                    error: "Could not dismiss archive suggestion. Try again.",
                  });
              },
            )
            .finally(() => {
              pending.current = false;
            });
        }}
        className={
          quiet
            ? `${buttonVariants({ variant: "ghost" })} text-muted-foreground`
            : "inline-flex min-h-7 shrink-0 cursor-pointer items-center rounded-md border border-border px-2.5 text-xs font-medium text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
        }
      >
        {quiet ? (
          "Not ready"
        ) : compact ? (
          <Icon name="X" className="size-3.5" aria-hidden="true" />
        ) : (
          "Not ready to archive"
        )}
      </button>
      {state.kind === "failed" ? (
        <span role="alert" className="text-xs text-destructive-text">
          {state.error}
        </span>
      ) : null}
    </span>
  );
}

export function ArchiveButton({
  thread,
  compact = false,
  quiet = false,
}: {
  thread: PluginSidebarThread;
  compact?: boolean;
  quiet?: boolean;
}) {
  const [state, setState] = useState<ArchiveState>({ kind: "idle" });
  const pending = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const archive = experimental_useThreadActions(
    {
      ...thread,
      shelvedAt: thread.experimental_shelvedAt,
      environment: thread.environment?.id
        ? { id: thread.environment.id, path: thread.environment.path }
        : null,
    },
    { keys: ["omnyo--core/archive"] },
  )[0]?.action;

  return (
    <button
      type="button"
      disabled={archive === undefined || state.kind === "archiving"}
      aria-label="Archive"
      title={
        compact ? "Archive" : quiet ? "Archive this chat. You can unarchive it later." : undefined
      }
      onClick={() => {
        if (archive === undefined || pending.current) return;
        pending.current = true;
        setState({ kind: "archiving" });

        void archive
          .run()
          .catch(() => {})
          .finally(() => {
            pending.current = false;

            if (mounted.current) setState({ kind: "idle" });
          });
      }}
      className={
        quiet
          ? buttonVariants({ variant: "default" })
          : "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
      }
    >
      <Icon name="Archive" className="size-3.5" aria-hidden="true" />
      {compact && !quiet ? null : "Archive"}
    </button>
  );
}

export interface GlanceViewProps {
  threadId: string;
  variant: "sheet" | "popover" | "aside";
  display: GlanceDisplay;
  presentation: CardPresentation;
  goal: string | null;
  work: WorkSummary | null;
  readiness: Readiness;
  archive: PluginSidebarThread | null;
  showArchiveAction: boolean;
  card: Card | null;
  proofs: ProofLink[];
  diff: CardDiff | null;
  stale: boolean;
  error: string | null;
  seenError: boolean;
  refresh: () => void;
  bodyId?: string;
  loopIterations?: number | null;
  extraFooter?: ReactNode;
  onCollapse?: () => void;
  headerButtonProps?: ButtonHTMLAttributes<HTMLButtonElement> & {
    "data-glance-card-toggle"?: string;
    "data-glance-kind"?: GlanceDisplay["kind"];
    "data-glance-status"?: CardPresentation["status"];
  };
}

function GlanceNextSection({
  threadId,
  variant,
  display,
  presentation,
  work,
  readiness,
  archive,
  showArchiveAction,
  onCollapse,
}: Pick<
  GlanceViewProps,
  | "threadId"
  | "variant"
  | "display"
  | "presentation"
  | "work"
  | "readiness"
  | "archive"
  | "showArchiveAction"
  | "onCollapse"
>) {
  if (work !== null && (work.primary.label === "failed" || (work.notices?.length ?? 0) > 0)) {
    return <StatusBanner threadId={threadId} work={work} compact />;
  }

  if (display.kind === "failed") {
    return (
      <div
        role="alert"
        className="flex items-start gap-2 rounded-lg bg-destructive/10 px-2.5 py-2 ring-1 ring-inset ring-destructive/25"
      >
        <Icon
          name="CircleX"
          className="mt-px size-3.5 shrink-0 text-destructive-text"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 space-y-0.5 text-xs">
          <p className="font-medium text-destructive-text">Failed</p>
          <p className="break-words text-foreground">
            {presentation.next ?? presentation.headline}
          </p>
        </div>
      </div>
    );
  }

  if (display.kind === "blocked") {
    const blockerText = presentation.blocker ?? presentation.headline;

    return (
      <div className="flex items-start gap-2 rounded-lg bg-destructive/10 px-2.5 py-2 ring-1 ring-inset ring-destructive/25">
        <Icon
          name="Unavailable"
          className="mt-px size-3.5 shrink-0 text-destructive-text"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 space-y-0.5 text-xs text-destructive-text">
          <p className="font-medium text-destructive-text">Blocked</p>
          <p className="break-words font-medium text-destructive-text">{blockerText}</p>
          {presentation.next !== null && presentation.next !== blockerText ? (
            <p className="break-words text-muted-foreground">{presentation.next}</p>
          ) : null}
        </div>
      </div>
    );
  }

  if (display.kind === "needs-you") {
    const detail = presentation.next ?? presentation.blocker;

    return (
      <div className="flex items-start gap-2 rounded-lg bg-warning/10 px-2.5 py-2 ring-1 ring-inset ring-warning/25">
        <span
          aria-hidden="true"
          className="mt-1 size-2 shrink-0 rounded-full bg-warning ring-[3px] ring-warning/20"
        />
        <div className="min-w-0 flex-1 space-y-0.5 text-xs">
          <p className="font-medium text-warning-text">Needs you</p>
          {detail !== null ? (
            <p className="break-words text-foreground">{detail}</p>
          ) : (
            <p className="text-foreground">Waiting for your reply.</p>
          )}
        </div>
        <button
          type="button"
          className="h-7 shrink-0 cursor-pointer rounded-md px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => {
            focusPrimaryComposer();

            if (variant === "sheet" && onCollapse !== undefined) onCollapse();
          }}
        >
          Reply
        </button>
      </div>
    );
  }

  if (archive !== null && showArchiveAction) {
    return (
      <div
        role="group"
        aria-label={readyLabel}
        className="flex flex-wrap items-center gap-2 rounded-lg bg-success/10 px-2.5 py-1.5"
      >
        <Icon name="CircleCheck" className="size-3.5 shrink-0 text-success" aria-hidden="true" />
        <span className="text-xs font-medium text-foreground">{readyLabel}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <NotReadyButton thread={archive} quiet />
          <ArchiveButton thread={archive} quiet />
        </div>
      </div>
    );
  }

  const lines = nextLines(presentation, readiness);

  if (lines.length === 0) return null;

  return (
    <div className="space-y-1">
      {lines.map((line) => (
        <p
          key={line.text}
          className={`flex min-w-0 items-baseline gap-1.5 text-xs leading-snug ${toneClasses[line.tone]}`}
        >
          {line.icon === null ? (
            <span className="font-medium text-subtle-foreground">Next</span>
          ) : (
            <Icon
              name={line.icon}
              className="size-3.5 shrink-0 translate-y-0.5"
              aria-hidden="true"
            />
          )}
          <span className="min-w-0 break-words">{line.text}</span>
        </p>
      ))}
    </div>
  );
}

function ProgressHeaderContent({
  display,
  presentation,
  loopIterations,
  showGrabber,
  includeSrStatus,
}: {
  display: GlanceDisplay;
  presentation: CardPresentation;
  loopIterations: number | null | undefined;
  showGrabber: boolean;
  includeSrStatus: boolean;
}) {
  return (
    <>
      {showGrabber ? (
        <span
          aria-hidden="true"
          className="mx-auto mb-2 hidden h-1 w-9 rounded-full bg-foreground/15 pointer-coarse:block"
        />
      ) : null}
      <div className="flex items-baseline justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 text-xs">
          {display.step === null ? (
            <>
              <GlanceStatusMark
                kind={display.kind}
                step={display.step}
                complete={display.complete}
              />
              <StatusChip status={presentation.status} />
            </>
          ) : (
            <>
              {includeSrStatus &&
              !(display.complete && display.statusWord === "Done") &&
              display.kind !== "needs-you" &&
              display.kind !== "blocked" &&
              display.kind !== "failed" ? (
                <span className="sr-only">{display.statusWord}</span>
              ) : null}
              {display.complete ? (
                <Icon
                  name="CircleCheck"
                  className="size-3.5 shrink-0 text-success"
                  aria-hidden="true"
                />
              ) : null}
              <span className="font-semibold text-foreground">
                {display.complete ? "Done" : display.phaseLabel}
              </span>
              <span className="text-muted-foreground tabular-nums">
                {display.complete ? "· 4 of 4" : `· Step ${display.step} of 4`}
              </span>
            </>
          )}
        </span>
        {loopIterations !== undefined && loopIterations !== null ? (
          <span className="shrink-0 text-2xs tabular-nums text-subtle-foreground">
            {`↻ ${loopIterations}`}
          </span>
        ) : null}
      </div>
      {display.step === null ? null : (
        <>
          <GlancePhaseMeter
            step={display.step}
            complete={display.complete}
            kind={display.kind}
            className="mt-2 grid grid-cols-4 gap-1"
          />
          <span
            aria-hidden="true"
            className="mt-1 hidden grid-cols-4 gap-1 text-2xs text-subtle-foreground @[20rem]:grid"
          >
            {GLANCE_PHASES.map((phase, index) => (
              <span
                key={phase}
                className={
                  !display.complete && index + 1 === display.step
                    ? "truncate font-medium text-foreground"
                    : "truncate"
                }
              >
                {phaseLabels[phase]}
              </span>
            ))}
          </span>
        </>
      )}
    </>
  );
}

export function GlanceView({
  threadId,
  variant,
  display,
  presentation,
  goal,
  work,
  readiness,
  archive,
  showArchiveAction,
  card,
  proofs,
  diff,
  stale,
  error,
  seenError,
  refresh,
  bodyId,
  loopIterations,
  extraFooter,
  onCollapse,
  headerButtonProps,
}: GlanceViewProps) {
  const [goalExpanded, setGoalExpanded] = useState(false);
  const changed = changedFields(diff);
  const cleanedGoal = goal !== null && goal.trim() !== "" ? goal.trim() : null;

  const distinctGoal =
    cleanedGoal !== null && cleanedGoal !== presentation.headline.trim() ? cleanedGoal : null;

  const facts = card?.facts ?? [];
  const deliverables = card?.deliverables ?? [];
  const proof = card?.proof ?? [];
  const hasLowerSections = facts.length > 0 || deliverables.length > 0 || proof.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden @container">
      {variant === "sheet" && headerButtonProps !== undefined ? (
        <button
          type="button"
          {...headerButtonProps}
          className="block w-full shrink-0 cursor-pointer px-3.5 pt-2.5 pb-2.5 text-left transition-colors hover:bg-state-hover/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <ProgressHeaderContent
            display={display}
            presentation={presentation}
            loopIterations={loopIterations}
            showGrabber
            includeSrStatus={false}
          />
        </button>
      ) : (
        <header className="shrink-0 px-3.5 pt-3 pb-2.5">
          <ProgressHeaderContent
            display={display}
            presentation={presentation}
            loopIterations={loopIterations}
            showGrabber={false}
            includeSrStatus
          />
        </header>
      )}
      <div
        id={bodyId}
        data-omnyo-glance-scroll=""
        className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3.5 pb-3.5 pt-0.5 [--scrollbar-inset:8px]"
      >
        {variant === "sheet" || !stale ? null : <StaleStatus stale />}
        {distinctGoal === null ? null : (
          <button
            type="button"
            className="block w-full cursor-pointer text-left text-xs leading-snug text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => setGoalExpanded(!goalExpanded)}
          >
            <span className={goalExpanded ? "" : "line-clamp-2"}>
              <span className="font-medium text-subtle-foreground">Goal </span>
              <span>{distinctGoal}</span>
            </span>
          </button>
        )}
        <div
          className={`border-l-2 pl-2.5 ${display.kind === "working" ? "border-timeline-accent" : "border-border"}`}
        >
          <p className="flex items-center gap-1.5 text-caption font-medium text-subtle-foreground">
            <span>Now</span>
            {changed.has("headline") ? (
              <span aria-hidden="true" className="size-1.5 rounded-full bg-timeline-accent" />
            ) : null}
          </p>
          <p
            key={presentation.headline}
            aria-live="polite"
            className="mt-0.5 text-sm font-medium leading-snug text-foreground text-pretty motion-safe:animate-[glance-text-in_var(--motion-duration-base)_var(--motion-ease-out)] motion-reduce:animate-none"
          >
            {presentation.headline}
          </p>
        </div>
        <GlanceNextSection
          threadId={threadId}
          variant={variant}
          display={display}
          presentation={presentation}
          work={work}
          readiness={readiness}
          archive={archive}
          showArchiveAction={showArchiveAction}
          onCollapse={onCollapse}
        />
        {presentation.lastReported === null || display.kind === "waiting" ? null : (
          <section
            aria-label="Last reported"
            className="space-y-0.5 rounded-lg bg-surface-recessed px-2.5 py-2 text-xs text-muted-foreground"
          >
            <h3 className="text-2xs font-medium uppercase tracking-wide text-subtle-foreground">
              Last reported
            </h3>
            <p className="break-words text-foreground">{presentation.lastReported.headline}</p>
            {presentation.lastReported.next === null ? null : (
              <p className="break-words">{presentation.lastReported.next}</p>
            )}
          </section>
        )}
        {hasLowerSections ? (
          <div className="space-y-3 border-t border-border-hairline pt-3">
            <CardFacts facts={facts} changed={changed.has("facts")} />
            <CardDeliverables deliverables={deliverables} changed={changed.has("deliverables")} />
            <CardEvidence proof={proof} proofs={proofs} changed={changed.has("proof")} />
          </div>
        ) : null}
        {extraFooter}
        <CardAlert error={error} seenError={seenError} refresh={refresh} className="" />
      </div>
    </div>
  );
}

function isAttention(status: CardPresentation["status"]) {
  return status === "needs-you" || status === "blocked";
}

interface GlanceStatusBarProps {
  display: GlanceDisplay;
  status: CardPresentation["status"];
  attentionPulse: boolean;
  bodyId: string;
  statusDescId: string;
  archive: PluginSidebarThread | null;
  showArchiveAction: boolean;
  compact: boolean;
  onExpand: () => void;
}

function GlanceStatusBar({
  display,
  status,
  attentionPulse,
  bodyId,
  statusDescId,
  archive,
  showArchiveAction,
  compact,
  onExpand,
}: GlanceStatusBarProps) {
  return (
    <div
      data-glance-kind={display.kind}
      data-kind={display.kind}
      className={`absolute inset-x-0 bottom-0 flex h-8 w-full min-w-0 items-center gap-1 rounded-xl border border-border-hairline bg-(--material-raised) px-2 text-xs backdrop-blur-xl transition-colors duration-(--motion-duration-fast) ease-(--motion-ease-standard) hover:bg-state-hover active:bg-state-active pointer-coarse:h-9 data-[kind=needs-you]:border-warning/30 data-[kind=blocked]:border-destructive/30 data-[kind=failed]:border-destructive/30 ${attentionPulse ? "motion-safe:animate-[glance-attention_calc(var(--motion-duration-slow)*3)_var(--motion-ease-out)]" : ""}`}
    >
      <button
        data-glance-card-toggle=""
        data-glance-kind={display.kind}
        data-glance-status={status}
        type="button"
        aria-label="Chat card"
        aria-expanded={false}
        aria-controls={bodyId}
        aria-describedby={statusDescId}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onClick={onExpand}
      >
        <span className="flex w-[26px] shrink-0 items-center justify-center">
          <GlanceStatusMark kind={display.kind} step={display.step} complete={display.complete} />
        </span>
        <span
          key={display.line}
          data-glance-fade=""
          data-quiet={
            display.kind === "waiting" || display.kind === "idle" || display.kind === "done"
              ? ""
              : undefined
          }
          title={display.line}
          className="min-w-0 flex-1 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,#000_calc(100%-2.5rem),transparent)] motion-safe:animate-[glance-text-in_var(--motion-duration-base)_var(--motion-ease-out)] motion-reduce:animate-none text-foreground data-[quiet]:text-muted-foreground"
        >
          {display.line}
        </span>
      </button>
      {archive !== null && showArchiveAction ? (
        <span className="flex shrink-0 items-center gap-1">
          <NotReadyButton thread={archive} compact={compact} />
          <ArchiveButton thread={archive} compact={compact} />
        </span>
      ) : null}
    </div>
  );
}

interface GlanceCardProps {
  threadId: string;
  showArchiveAction?: boolean;
}

export function GlanceCard({ threadId, showArchiveAction = true }: GlanceCardProps) {
  const pluginId = experimental_usePluginId();
  const compact = useIsCompactViewport();

  const [expansion, setExpansion] = useState(() =>
    readGlanceExpansion(sessionStorage, pluginId, threadId),
  );

  const [workOpen, setWorkOpen] = useState(false);

  const { source, card } = useChatCard(threadId);
  const seenError = useMarkSeen(threadId, source, true);
  const { diff, error, refresh, current, loading } = source;
  const bodyId = useId();
  const statusDescId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const dragStartYRef = useRef<number | null>(null);
  const previousKindRef = useRef<GlanceDisplay["kind"] | null>(null);

  const view = card.kind === "card" ? card.view : null;
  const presentation = card.kind === "hidden" || card.kind === "failed" ? null : card.presentation;
  const work = card.kind === "card" || card.kind === "work" ? card.work : null;
  const thread = card.kind === "card" || card.kind === "work" ? card.thread : undefined;

  const archive =
    card.kind === "card"
      ? card.archive
      : card.kind === "work" && card.ready && thread !== undefined && !thread.isArchived
        ? thread
        : null;

  const readiness: Readiness =
    card.kind === "card" ? card.readiness : card.kind === "work" && card.ready ? "ready" : "absent";

  const readyToArchive =
    (archive !== null && showArchiveAction) ||
    (card.kind === "work" && card.ready && showArchiveAction);

  const display =
    presentation === null
      ? null
      : resolveGlanceDisplay({
          status: presentation.status,
          phase: view?.card.phase ?? null,
          headline: presentation.headline,
          sidebarSummary: view?.card.sidebarSummary ?? null,
          goal: view?.card.goal ?? null,
          blocker: presentation.blocker,
          next: presentation.next,
          workReason: work?.primary.reason.text ?? null,
          threadTitle: thread?.displayTitle ?? null,
          readyToArchive,
        });

  const attention = presentation !== null && isAttention(presentation.status);

  const open =
    view === null
      ? workOpen
      : expansion !== null && (!attention || expansion.revision === view.revision)
        ? expansion.open
        : attention;

  const setOpen = (next: boolean) => {
    if (view === null) {
      setWorkOpen(next);

      return;
    }

    const saved = writeGlanceExpansion(sessionStorage, pluginId, threadId, {
      revision: view.revision,
      open: next,
    });

    setExpansion(saved);
  };

  useEffect(() => {
    if (!open) return;

    let pointerDown: { x: number; y: number } | null = null;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;

      if (
        target instanceof Node &&
        !sectionRef.current?.contains(target) &&
        !(target instanceof Element && target.closest("[data-omnyo-portaled-overlay]") !== null)
      ) {
        pointerDown = { x: event.clientX, y: event.clientY };
      } else {
        pointerDown = null;
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      if (pointerDown === null) return;
      const moved = Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y);
      const target = event.target;
      pointerDown = null;

      if (
        moved < 8 &&
        target instanceof Node &&
        !sectionRef.current?.contains(target) &&
        !(target instanceof Element && target.closest("[data-omnyo-portaled-overlay]") !== null)
      ) {
        setOpen(false);
      }
    };

    const onFocusIn = (event: FocusEvent) => {
      if (window.matchMedia?.("(pointer: coarse)").matches !== true) return;

      const target = event.target;

      if (
        target instanceof Element &&
        !sectionRef.current?.contains(target) &&
        target.matches("textarea, [contenteditable='true']")
      ) {
        setOpen(false);
      }
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("focusin", onFocusIn);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [open, view?.revision, pluginId, threadId]);

  const currentKind = display?.kind ?? null;

  const attentionPulse =
    currentKind === "needs-you" &&
    previousKindRef.current !== null &&
    previousKindRef.current !== "needs-you";

  useEffect(() => {
    previousKindRef.current = currentKind;
  }, [currentKind]);

  if (card.kind === "hidden") return null;

  if (card.kind === "failed") {
    return (
      <div
        className="flex min-h-8 items-center gap-2 rounded-xl border border-border-hairline bg-(--material-raised) px-3 py-1.5 text-xs text-destructive-text backdrop-blur-xl"
        role="alert"
      >
        <Icon name="CircleX" className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 whitespace-normal leading-snug">{card.error}</span>
        <Button variant="soft" size="xs" onClick={refresh}>
          Retry
        </Button>
      </div>
    );
  }

  if (
    card.kind === "work" &&
    (card.work.primary.label === "failed" || (card.work.notices?.length ?? 0) > 0)
  ) {
    return <StatusBanner threadId={threadId} work={card.work} compact />;
  }

  if (display === null || presentation === null) return null;

  const complete = archive !== null;
  const freshness = card.kind === "card" ? card.freshness : display.line;

  const copyItems: ResourceOverflowMenuItem[] = [
    {
      label: open ? "Collapse card" : "Expand card",
      icon: open ? "ChevronUp" : "ChevronDown",
      onSelect: () => setOpen(!open),
    },
    {
      label: "Copy status",
      icon: "Copy",
      onSelect: () => void experimental_copyToClipboard({ text: display.line }),
    },
    ...(presentation.headline !== display.line
      ? [
          {
            label: "Copy headline",
            icon: "Copy" as const,
            onSelect: () => void experimental_copyToClipboard({ text: presentation.headline }),
          },
        ]
      : []),
  ];

  const onHeaderPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    dragStartYRef.current = event.clientY;
  };

  const onHeaderPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const startY = dragStartYRef.current;
    dragStartYRef.current = null;

    if (startY !== null && event.clientY - startY > 32) {
      setOpen(false);
    }
  };

  const onHeaderPointerCancel = () => {
    dragStartYRef.current = null;
  };

  return (
    <ResourceContextMenu
      label="Chat card"
      items={copyItems}
      shouldOpen={(event) =>
        isContainerContextMenuTarget(event.target, "a, details") ||
        Boolean(
          event.target instanceof Element &&
          event.target.closest("button[data-glance-card-toggle]") !== null,
        )
      }
    >
      <section
        ref={sectionRef}
        data-glance-card=""
        data-glance-kind={display.kind}
        data-glance-status={presentation.status}
        data-glance-complete={complete || undefined}
        className="relative min-w-0 md:mb-1.5"
      >
        <LastLoaded current={current} loading={loading} />
        <StaleStatus stale={card.stale} />
        {!current ? (
          <span className="sr-only">{loading ? "Checking…" : "Update unavailable"}</span>
        ) : null}
        <span id={statusDescId} className="sr-only">
          {`${display.statusWord}. ${display.line}. ${freshness}`}
        </span>
        <div className="relative h-8 pointer-coarse:h-9">
          {open ? (
            <div className="absolute inset-x-0 bottom-0 z-20 flex max-h-[48vh] flex-col overflow-hidden rounded-2xl border border-border-hairline bg-(--material-raised) shadow-(--material-shadow-float) backdrop-blur-xl motion-safe:animate-[glance-text-in_var(--motion-duration-base)_var(--motion-ease-out)] motion-reduce:animate-none">
              <GlanceView
                threadId={threadId}
                variant="sheet"
                display={display}
                presentation={presentation}
                goal={view?.card.goal ?? thread?.displayTitle ?? null}
                work={work}
                readiness={readiness}
                archive={archive}
                showArchiveAction={showArchiveAction}
                card={view?.card ?? null}
                proofs={view?.proofs ?? []}
                diff={diff}
                stale={card.stale}
                error={error}
                seenError={seenError}
                refresh={refresh}
                bodyId={bodyId}
                onCollapse={() => setOpen(false)}
                headerButtonProps={{
                  "data-glance-card-toggle": "",
                  "data-glance-kind": display.kind,
                  "data-glance-status": presentation.status,
                  "aria-label": "Chat card",
                  "aria-expanded": true,
                  "aria-controls": bodyId,
                  "aria-describedby": statusDescId,
                  onClick: () => setOpen(false),
                  onPointerDown: onHeaderPointerDown,
                  onPointerUp: onHeaderPointerUp,
                  onPointerCancel: onHeaderPointerCancel,
                }}
              />
            </div>
          ) : (
            <>
              <GlanceStatusBar
                display={display}
                status={presentation.status}
                attentionPulse={attentionPulse}
                bodyId={bodyId}
                statusDescId={statusDescId}
                archive={archive}
                showArchiveAction={showArchiveAction}
                compact={compact}
                onExpand={() => setOpen(true)}
              />
              <div id={bodyId} hidden />
            </>
          )}
        </div>
        {!open ? (
          <CardAlert error={error} seenError={seenError} refresh={refresh} className="mt-1 px-1" />
        ) : null}
      </section>
    </ResourceContextMenu>
  );
}
