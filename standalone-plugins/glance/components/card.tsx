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
import { Notice } from "@omnyo/shared-ui/notice";
import { ResourceContextMenu, type ResourceOverflowMenuItem } from "@omnyo/shared-ui/resource-list";
import type { Card, CardDiff, ProofLink } from "../contract";
import { readGlanceExpansion, writeGlanceExpansion } from "../lib/expansion-storage";
import { useChatCard, useMarkSeen, type WorkSummary } from "./chat-card";
import {
  changedFields,
  deliverableIconName,
  describeStatus,
  resolveGlanceDisplay,
  type GlanceDisplay,
} from "./glance-model";
import { repeatsOverview, type ArchiveOverview } from "./overview";
import type { CardPresentation } from "./presentation";
import { ProjectImagePreview } from "./project-image";
import type { Readiness } from "./readiness";
import { GlanceStatusMark, nextLines, readyLabel, StaleStatus, toneClasses } from "./shared";
import { StatusBanner } from "./status-banner";

interface ProofRowProps {
  entry: Card["proof"][number];
  link: ProofLink | undefined;
}

const proofLabels = {
  reproduced: "Reproduced",
  inspected: "Inspected",
  hypothesis: "Hypothesis",
};

function needsLink(entry: ProofRowProps["entry"], link: ProofLink | undefined) {
  return !link?.linked && (entry.command !== undefined || entry.eventSeq !== undefined);
}

function failedRun(link: ProofLink | undefined) {
  return (
    link?.linked && ((link.exitCode !== null && link.exitCode !== 0) || link.status === "failed")
  );
}

function DisclosureLabel({ children }: { children: ReactNode }) {
  return (
    <summary
      data-glance-summary=""
      className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-md py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-10 [&::-webkit-details-marker]:hidden"
    >
      <Icon name="ChevronRight" aria-hidden className="size-3.5 shrink-0" />
      {children}
    </summary>
  );
}

function Changed({ when }: { when: boolean }) {
  return when ? (
    <span
      role="img"
      aria-label="Changed since you last looked"
      className="inline-block size-1.5 shrink-0 rounded-full bg-timeline-accent"
    />
  ) : null;
}

function ProofRow({ entry, link }: ProofRowProps) {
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

  return (
    <ResourceContextMenu
      label="Evidence item"
      items={proofItems}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target, "pre")}
    >
      <li className="min-w-0 space-y-1 py-1.5 first:pt-0 last:pb-0 [overflow-wrap:anywhere]">
        <p className="text-caption text-muted-foreground">
          {proofLabels[entry.kind]}
          {needsLink(entry, link) ? (
            <span className="ml-2 text-warning-text">Not linked</span>
          ) : null}
        </p>
        <p className="text-xs leading-normal">{entry.claim}</p>
        {entry.ref === undefined ? null : (
          <p className="text-caption text-muted-foreground">{entry.ref}</p>
        )}
        {link?.linked ? (
          <p
            className={
              failedRun(link)
                ? "text-caption text-destructive-text"
                : "text-caption text-muted-foreground"
            }
          >
            {`Event ${link.eventSeq}`}
            {link.status === null ? "" : ` · ${link.status}`}
            {link.exitCode === null ? "" : ` · Exit ${link.exitCode}`}
          </p>
        ) : null}
        {command !== undefined || link?.linked ? (
          <details>
            <DisclosureLabel>{link?.linked ? "Command and output" : "Command"}</DisclosureLabel>
            {command === undefined ? null : (
              <pre className="whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-surface-recessed px-2 py-1.5 font-mono text-2xs text-foreground">
                {command}
              </pre>
            )}
            {link?.linked ? (
              <>
                {link.cwd === null ? null : (
                  <p className="text-caption text-subtle-foreground">{link.cwd}</p>
                )}
                {link.excerptUnavailable ? (
                  <p className="text-caption text-muted-foreground">Output excerpt unavailable.</p>
                ) : link.excerpt === null || link.excerpt === "" ? (
                  <p className="text-caption text-muted-foreground">No text output.</p>
                ) : (
                  <pre className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-surface-recessed px-2 py-1.5 font-mono text-2xs leading-relaxed text-readback-foreground">
                    {link.excerpt}
                  </pre>
                )}
              </>
            ) : null}
          </details>
        ) : null}
      </li>
    </ResourceContextMenu>
  );
}

function escapeLinkTitle(title: string) {
  return title.replace(/[\\[\]]/gu, "\\$&");
}

function CardFacts({ facts, changed }: { facts: Card["facts"]; changed: boolean }) {
  if (facts.length === 0) return null;

  return (
    <dl
      className="min-w-0 space-y-1.5 border-t border-border-hairline pt-2.5 text-xs"
      aria-label="Facts"
    >
      {facts.map(({ label, value, tone }, index) => {
        const long = value.length > 24 || label.length + value.length > 35;

        return (
          <div
            key={label}
            className={
              long
                ? "min-w-0 [overflow-wrap:anywhere]"
                : "flex flex-wrap items-baseline justify-between gap-x-2 [overflow-wrap:anywhere]"
            }
          >
            <dt className="min-w-0 text-muted-foreground">
              {label} {index === 0 ? <Changed when={changed} /> : null}
            </dt>
            <dd
              className={`min-w-0 font-medium tabular-nums ${long ? "text-foreground" : toneClasses[tone]}`}
            >
              {long && (tone === "warning" || tone === "negative") ? (
                <Icon
                  name="AlertTriangle"
                  className={`mr-1 inline size-3.5 ${toneClasses[tone]}`}
                  aria-label={tone === "negative" ? "Issue" : "Warning"}
                />
              ) : null}
              {value}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function FileList({ deliverables }: { deliverables: Card["deliverables"] }) {
  return (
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
              <div className="group flex items-start gap-2 rounded-lg py-1 transition-colors hover:bg-state-hover active:bg-state-active">
                <span className="mt-0.5 grid shrink-0 place-items-center">
                  <Icon
                    name={deliverableIconName(deliverable.href)}
                    className="size-4 text-muted-foreground"
                    aria-hidden="true"
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <Markdown
                    content={`[${escapeLinkTitle(deliverable.title)}](<${deliverable.href}>)`}
                    className="min-w-0 text-xs font-medium [overflow-wrap:anywhere] [&>p]:m-0 [&_a]:text-timeline-accent [&_a]:[overflow-wrap:anywhere] [&_a]:whitespace-normal [&_a]:no-underline [&_a]:hover:underline"
                  />
                  {deliverable.meta === undefined ? null : (
                    <p className="[overflow-wrap:anywhere] text-caption text-muted-foreground">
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
  );
}

function CardDeliverables({
  deliverables,
  changed,
}: {
  deliverables: Card["deliverables"];
  changed: boolean;
}) {
  if (!deliverables.length) return null;
  const more = deliverables.slice(2);
  const links = more.some((file) => /^https?:/iu.test(file.href));
  const noun = links ? "item" : "file";

  return (
    <section
      aria-label="Deliverables"
      className="relative min-w-0 border-t border-border-hairline pt-1.5"
    >
      {changed ? (
        <span className="absolute -left-2.5 top-2">
          <Changed when />
        </span>
      ) : null}
      <FileList deliverables={deliverables.slice(0, 2)} />
      {more.length ? (
        <details className="group/files">
          <DisclosureLabel>
            <span className="group-open/files:hidden">{`${more.length} more ${noun}${more.length === 1 ? "" : "s"}`}</span>
            <span className="hidden group-open/files:inline">
              {links ? "Show fewer items" : "Show fewer files"}
            </span>
          </DisclosureLabel>
          <FileList deliverables={more} />
        </details>
      ) : null}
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

  const rows = proof.map((entry, index) => ({
    entry,
    link: proofs.find((link) => link.index === index),
  }));

  const unlinked = rows.filter(({ entry, link }) => needsLink(entry, link)).length;
  const failed = rows.filter(({ link }) => failedRun(link)).length;

  return (
    <section aria-label="Evidence" className="min-w-0 border-t border-border-hairline pt-1">
      <details>
        <DisclosureLabel>
          <span className="font-medium text-foreground">Evidence</span>
          <span className="tabular-nums">{rows.length}</span>
          <Changed when={changed} />
          <span className="ml-auto flex flex-wrap justify-end gap-x-2 text-caption">
            {failed ? <span className="text-destructive-text">{failed} failed</span> : null}
            {unlinked ? <span className="text-warning-text">{unlinked} unlinked</span> : null}
          </span>
        </DisclosureLabel>
        <ul className="mt-1.5 divide-y divide-border-hairline">
          {rows.map(({ entry, link }, index) => (
            <ProofRow key={index} entry={entry} link={link} />
          ))}
        </ul>
      </details>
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
            ? "Not ready: pause until verified completion. A second dismissal pauses suggestions until manually resumed."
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
            ? `${buttonVariants({ variant: "ghost", size: "xs" })} text-muted-foreground`
            : "inline-flex min-h-7 shrink-0 cursor-pointer items-center rounded-md border border-border px-2.5 text-xs font-medium text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
        }
      >
        {quiet ? (
          <>
            <Icon name="Clock" className="size-3.5" aria-hidden />
            Not ready
          </>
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
          ? buttonVariants({ variant: "default", size: "xs" })
          : "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60"
      }
    >
      <Icon name="Archive" className="size-3.5" aria-hidden="true" />
      {compact && !quiet ? null : "Archive"}
    </button>
  );
}

export interface GlanceViewProps {
  overview?: ArchiveOverview | null;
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
  variant,
  display,
  presentation,
  readiness,
  archive,
  showArchiveAction,
  onCollapse,
}: Pick<
  GlanceViewProps,
  | "variant"
  | "display"
  | "presentation"
  | "readiness"
  | "archive"
  | "showArchiveAction"
  | "onCollapse"
>) {
  if (display.kind === "needs-you") {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {display.next ? (
          <p className="min-w-0 flex-auto text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {display.next}
          </p>
        ) : null}
        <Button
          variant="soft"
          size="xs"
          onClick={() => {
            if (variant !== "aside") onCollapse?.();
            focusPrimaryComposer();
          }}
        >
          Reply
        </Button>
      </div>
    );
  }

  if (archive !== null && showArchiveAction) {
    return (
      <Notice
        icon="Archive"
        role="group"
        aria-label={readyLabel}
        heading={readyLabel}
        actions={
          <>
            <NotReadyButton thread={archive} quiet />
            <ArchiveButton thread={archive} quiet />
          </>
        }
      />
    );
  }

  const lines = nextLines(
    { ...presentation, blocker: null, next: display.next },
    display.kind === "done" ? readiness : "absent",
  );

  if (lines.length === 0) return null;

  return (
    <div className="space-y-1">
      {lines.map((line) => (
        <p
          key={line.text}
          data-glance-archive-next={line.icon === "Archive" ? "" : undefined}
          className="flex min-w-0 items-baseline gap-1.5 text-xs leading-snug text-muted-foreground"
        >
          {line.icon ? (
            <Icon name={line.icon} className="size-3.5 shrink-0 self-center" aria-hidden />
          ) : line.text === display.next ? (
            <span className="shrink-0 font-medium">Next</span>
          ) : null}
          <span className="min-w-0 [overflow-wrap:anywhere]">{line.text}</span>
        </p>
      ))}
    </div>
  );
}

export function CloseCardButton({ onClose }: { onClose: () => void }) {
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      aria-label="Close chat card"
      className="size-7 shrink-0 p-0 text-muted-foreground pointer-coarse:size-10"
      onClick={onClose}
    >
      <Icon name="X" className="size-4" aria-hidden />
    </Button>
  );
}

export function GlanceView({
  overview = null,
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
  const changed = changedFields(diff);
  const { headline, heading, kind } = display;
  const previous = presentation.lastReported;
  const context = goal && goal.trim() !== headline ? goal.trim() : null;
  const banner = work && (work.primary.label === "failed" || work.notices?.length) ? work : null;
  const reportedFailure = banner?.primary.label === "failed" && kind === "failed";
  const blocker = kind === "blocked" ? presentation.blocker : null;

  const resources = card ? (
    <>
      <CardDeliverables deliverables={card.deliverables} changed={changed.has("deliverables")} />
      <CardFacts facts={card.facts} changed={changed.has("facts")} />
      <CardEvidence proof={card.proof} proofs={proofs} changed={changed.has("proof")} />
    </>
  ) : null;

  const completed = kind === "done" || kind === "ready-to-archive";

  const next = reportedFailure ? null : (
    <GlanceNextSection
      variant={variant}
      display={display}
      presentation={presentation}
      readiness={readiness}
      archive={archive}
      showArchiveAction={showArchiveAction}
      onCollapse={onCollapse}
    />
  );

  const status = (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium">
      <GlanceStatusMark kind={kind} />
      {heading}
    </span>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 py-1.5 pl-3.5 pr-1.5">
        {variant === "sheet" && headerButtonProps ? (
          <button
            type="button"
            {...headerButtonProps}
            className="flex min-h-7 cursor-pointer items-center rounded-md text-left hover:bg-state-hover focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-10"
          >
            {status}
          </button>
        ) : (
          status
        )}
        {context ? (
          <details className="group/goal min-w-0 flex-1 text-xs text-muted-foreground">
            <summary
              title={context}
              aria-label={`Goal: ${context}`}
              className="flex cursor-pointer list-none items-center gap-1.5 py-1 hover:text-foreground [&::-webkit-details-marker]:hidden"
            >
              <span aria-hidden>·</span>
              <span className="min-w-0 truncate group-open/goal:whitespace-normal group-open/goal:[overflow-wrap:anywhere]">
                {context}
              </span>
            </summary>
          </details>
        ) : (
          <span className="flex-1" />
        )}
        {loopIterations != null ? (
          <span className="shrink-0 text-2xs tabular-nums text-subtle-foreground">{`↻ ${loopIterations}`}</span>
        ) : null}
        {onCollapse && <CloseCardButton onClose={onCollapse} />}
      </div>
      <div
        id={bodyId}
        data-omnyo-glance-scroll=""
        className="min-h-0 min-w-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-3.5 pb-3 empty:hidden [--scrollbar-inset:8px]"
      >
        {variant === "sheet" || !stale ? null : <StaleStatus stale />}
        {headline && !reportedFailure ? (
          <p
            key={headline}
            data-glance-archive-shared={repeatsOverview(overview, headline) ? "" : undefined}
            aria-live="polite"
            className="text-sm font-medium leading-snug text-pretty [overflow-wrap:anywhere]"
          >
            {headline} <Changed when={changed.has("headline")} />
          </p>
        ) : null}
        {blocker && blocker !== headline && banner?.primary.label !== "blocked" ? (
          <p className="text-xs leading-snug text-destructive-text [overflow-wrap:anywhere]">
            {blocker}
          </p>
        ) : null}
        {banner ? <StatusBanner threadId={threadId} work={banner} /> : null}
        {completed ? null : next}
        {previous ? (
          <section aria-label="Last reported">
            <details>
              <DisclosureLabel>Last reported</DisclosureLabel>
              <div className="space-y-2.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                <p>{previous.headline}</p>
                {kind !== "waiting" && previous.next && previous.next !== previous.headline ? (
                  <p>{previous.next}</p>
                ) : null}
                {resources}
              </div>
            </details>
          </section>
        ) : (
          resources
        )}
        {completed ? next : null}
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
      data-glance-glass=""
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
        <span className="flex w-4 shrink-0 items-center justify-center">
          <GlanceStatusMark kind={display.kind} />
        </span>
        <span
          key={display.line}
          data-glance-fade=""
          data-quiet={
            display.kind === "waiting" || display.kind === "idle" || display.kind === "done"
              ? ""
              : undefined
          }
          title={describeStatus(display.statusWord, display.line)}
          className="min-w-0 flex-1 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,#000_calc(100%-2.5rem),transparent)] motion-safe:animate-[glance-text-in_var(--motion-duration-base)_var(--motion-ease-out)] motion-reduce:animate-none text-foreground data-[quiet]:text-muted-foreground"
        >
          {(status === "open" || status === "unassessed" || display.kind === "ready-to-archive") &&
          display.line !== display.statusWord ? (
            <span className="font-medium">{display.statusWord} · </span>
          ) : null}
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
    card.kind === "card" || card.kind === "work"
      ? resolveGlanceDisplay(card, readyToArchive)
      : null;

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
        data-glance-glass=""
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
    return <StatusBanner threadId={threadId} work={card.work} />;
  }

  if (display === null || presentation === null) return null;

  const complete = archive !== null;

  const description = describeStatus(
    display.statusWord,
    display.line,
    card.kind === "card" ? card.freshness : undefined,
  );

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
        isContainerContextMenuTarget(event.target, "a, pre") ||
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
          {description}
        </span>
        <div className="relative h-8 pointer-coarse:h-9">
          {open ? (
            <div className="absolute inset-x-0 bottom-0 z-20 flex max-h-[48vh] flex-col overflow-hidden rounded-2xl omnyo-glass-popover motion-safe:animate-[glance-text-in_var(--motion-duration-expand)_var(--motion-ease-out)] motion-reduce:animate-none">
              <GlanceView
                threadId={threadId}
                variant="sheet"
                display={display}
                presentation={presentation}
                goal={view?.card.goal ?? (display.headline ? thread?.displayTitle : null) ?? null}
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
