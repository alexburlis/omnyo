import "./onboarding-brand.css";

import { useState, type CSSProperties, type ReactNode } from "react";
import type { ExperimentalProviderIconProps } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { Switch } from "@omnyo/shared-ui/switch";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { PluginIcon } from "@/components/plugin/PluginIcon";
import { ProviderIcon } from "@/components/plugin/ProviderIcon";
import { BrowserSourceIcon } from "@/components/settings/BrowserSourceIcon";
import { useElementWidth } from "@/hooks/useElementWidth";
import {
  MACOS_APP_REGION_NO_DRAG_CLASS,
  MACOS_WINDOW_DRAG_CLASS,
} from "@/lib/omnyo-desktop";
import type {
  AgentSetupState,
  OnboardingStep,
  OnboardingStepId,
  SignInGuide,
} from "./onboarding-model";
import type { OnboardingEntry } from "./onboarding-telemetry";
import { SuccessCheck } from "./SuccessCheck";
import type { OnboardingProviderId } from "./provider-selection";
import {
  ONBOARDING_PROVIDERS,
  matchesOnboardingProvider,
} from "./provider-selection";

const CONTENT_COLUMN_CLASS = "mx-auto w-full max-w-[560px] px-6";

export interface OnboardingStepChrome {
  compact: boolean;
  entry?: OnboardingEntry;
  reserveMacosTrafficLights: boolean;
  steps: readonly OnboardingStep[];
  previousStep: OnboardingStepId | null;
  onSelectStep: (step: OnboardingStepId) => void;
  onSkipAll: () => void;
}

interface OnboardingLayoutProps {
  step: OnboardingStepId;
  steps: readonly OnboardingStep[];
  entry?: OnboardingEntry;
  compact?: boolean;
  reserveMacosTrafficLights?: boolean;
  previousStep?: OnboardingStepId | null;
  title: string;
  description: ReactNode;
  children: ReactNode;
  footerNote?: ReactNode;
  actionComplete?: boolean;
  actionCompleteLabel?: string;
  primaryLabel: string;
  primaryDisabled?: boolean;
  primaryBusy?: boolean;
  /** "outline" when the step body owns the main action, such as an import button. */
  primaryVariant?: "default" | "outline";
  secondaryLabel?: string;
  onPrimary: () => void;
  onSecondary?: () => void;
  onBack?: () => void;
  onSelectStep: (step: OnboardingStepId) => void;
  onSkipAll: () => void;
}

type ProgressMotion = "fill" | "complete" | "retract" | "reopen";

function progressMotion(
  index: number,
  activeIndex: number,
  previousIndex: number,
): ProgressMotion | undefined {
  if (previousIndex === -1 || previousIndex === activeIndex) return undefined;

  if (previousIndex < activeIndex) {
    if (index === activeIndex) return "fill";

    if (index >= previousIndex && index < activeIndex) return "complete";

    return undefined;
  }

  if (index === activeIndex) return "reopen";

  if (index > activeIndex && index <= previousIndex) return "retract";

  return undefined;
}

function OnboardingProgress({
  steps,
  activeIndex,
  previousIndex,
  compact,
  onSelectStep,
}: {
  steps: readonly OnboardingStep[];
  activeIndex: number;
  previousIndex: number;
  compact: boolean;
  onSelectStep: (step: OnboardingStepId) => void;
}) {
  const { ref: navRef, width: navWidth } = useElementWidth();
  const { ref: labelsRef, width: labelsWidth } = useElementWidth();

  const labelled = !compact && labelsWidth <= navWidth;

  return (
    <nav
      ref={navRef}
      aria-label="Setup steps"
      className={cn(
        "omnyo-onboarding-steps relative flex min-w-0 flex-1 items-center justify-center",
        labelled ? "gap-2" : "gap-1.5",
      )}
    >
      {compact ? null : (
        <span
          aria-hidden
          className="pointer-events-none invisible absolute left-0 top-0 h-0 w-0 overflow-hidden"
        >
          <span
            ref={labelsRef}
            className="flex w-max gap-2 whitespace-nowrap text-xs font-medium"
          >
            {steps.map((entry) => (
              <span key={entry.id} className="pl-4 pr-3">
                {entry.label}
              </span>
            ))}
          </span>
        </span>
      )}
      {steps.map((entry, index) => {
        const done = index < activeIndex;
        const active = index === activeIndex;
        const motion = progressMotion(index, activeIndex, previousIndex);

        const stagger =
          motion === "retract"
            ? previousIndex - index
            : motion === "complete"
              ? index - previousIndex
              : 0;

        return (
          <button
            key={entry.id}
            type="button"
            disabled={!done}
            aria-current={active ? "step" : undefined}
            aria-label={`Step ${index + 1}: ${entry.label}`}
            onClick={() => onSelectStep(entry.id)}
            data-motion={motion}
            style={{ "--step-stagger": stagger } as CSSProperties}
            className={cn(
              "group/step flex flex-col gap-1.5 rounded-sm text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              compact
                ? "w-8 py-2"
                : labelled
                  ? "min-w-max max-w-28 flex-1 basis-0 pt-1"
                  : "min-w-4 max-w-16 flex-1 py-2",
              MACOS_APP_REGION_NO_DRAG_CLASS,
              active && "text-foreground",
              done && "text-subtle-foreground hover:text-foreground",
              !active && !done && "text-muted-foreground",
            )}
          >
            {labelled ? (
              <span className="flex items-center whitespace-nowrap pr-3">
                {done || motion === "reopen" ? (
                  <span
                    aria-hidden
                    className="omnyo-onboarding-step-check flex w-4 shrink-0 overflow-hidden"
                  >
                    <Icon
                      name="Check"
                      aria-hidden
                      className="size-3 shrink-0 text-success-foreground"
                    />
                  </span>
                ) : null}
                <span>{entry.label}</span>
              </span>
            ) : null}
            <span
              aria-hidden
              className="relative h-0.5 w-full rounded-full bg-border"
            >
              <span
                data-filled={done || active}
                className={cn(
                  "omnyo-onboarding-step-fill absolute inset-0 rounded-full bg-foreground",
                  done &&
                    "opacity-50 group-hover/step:opacity-100 group-focus-within/step:opacity-100",
                )}
              />
              {motion === "fill" ? (
                <span className="omnyo-onboarding-step-comet" />
              ) : null}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

export function OnboardingLayout({
  step,
  steps,
  entry = "first_run",
  compact = false,
  reserveMacosTrafficLights = false,
  previousStep = null,
  title,
  description,
  children,
  footerNote,
  actionComplete = false,
  actionCompleteLabel,
  primaryLabel,
  primaryDisabled = false,
  primaryBusy = false,
  primaryVariant = "default",
  secondaryLabel,
  onPrimary,
  onSecondary,
  onBack,
  onSelectStep,
  onSkipAll,
}: OnboardingLayoutProps) {
  const activeIndex = steps.findIndex((entry) => entry.id === step);
  const revealStep = previousStep !== null;

  return (
    <div
      data-testid="onboarding"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <header
        className={cn(
          "flex h-12 shrink-0 items-center gap-3 pr-6",
          reserveMacosTrafficLights
            ? cn("pl-[84px]", MACOS_WINDOW_DRAG_CLASS)
            : "pl-6",
        )}
      >
        <OnboardingProgress
          steps={steps}
          activeIndex={activeIndex}
          previousIndex={
            previousStep === null
              ? -1
              : steps.findIndex((entry) => entry.id === previousStep)
          }
          compact={compact}
          onSelectStep={onSelectStep}
        />
        {entry === "replay" ? (
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "shrink-0 text-muted-foreground",
              MACOS_APP_REGION_NO_DRAG_CLASS,
            )}
            onClick={onSkipAll}
          >
            Close
          </Button>
        ) : null}
      </header>
      <div className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden">
        <div
          key={step}
          className={cn(
            CONTENT_COLUMN_CLASS,
            "flex min-h-0 flex-col",
            compact ? "gap-4 py-3" : "gap-5 py-4",
            revealStep &&
              "animate-in fade-in-0 slide-in-from-bottom-1.5 duration-(--motion-duration-base) ease-out",
          )}
        >
          <div className="flex shrink-0 flex-col gap-1.5">
            <h1
              className={cn(
                "text-balance font-semibold tracking-tight",
                compact ? "text-xl" : "text-2xl",
              )}
            >
              {title}
            </h1>
            <p className="text-pretty text-sm text-muted-foreground">
              {description}
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">{children}</div>
        </div>
      </div>
      <footer className="shrink-0 border-t border-border-hairline">
        <div
          className={cn(
            CONTENT_COLUMN_CLASS,
            "flex flex-wrap items-center gap-x-2 gap-y-1 py-3",
          )}
        >
          {onBack ? (
            <Button
              variant="ghost"
              size="sm"
              className="-ml-3 shrink-0"
              disabled={primaryBusy}
              onClick={onBack}
            >
              <Icon name="ArrowLeft" aria-hidden />
              Back
            </Button>
          ) : null}
          <span
            className={cn(
              "min-w-0 flex-1 text-pretty text-xs text-muted-foreground",
              compact && footerNote ? "order-first basis-full" : null,
            )}
          >
            {actionComplete ? (
              <SuccessCheck label={actionCompleteLabel ?? "Done"} />
            ) : (
              footerNote
            )}
          </span>
          {compact && footerNote ? <span className="flex-1" /> : null}
          {secondaryLabel && onSecondary ? (
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0"
              disabled={primaryBusy}
              onClick={onSecondary}
            >
              {secondaryLabel}
            </Button>
          ) : null}
          <Button
            variant={primaryVariant}
            className="min-w-28 shrink-0"
            disabled={primaryDisabled || primaryBusy}
            onClick={onPrimary}
          >
            {primaryBusy ? (
              <Icon name="Spinner" aria-hidden className="animate-spin" />
            ) : null}
            {primaryLabel}
            {primaryBusy ? null : <Icon name="ArrowRight" aria-hidden />}
          </Button>
        </div>
      </footer>
    </div>
  );
}

export interface OnboardingAgent {
  id: string;
  name: string;
  provider: ExperimentalProviderIconProps["provider"];
  state: AgentSetupState;
  expanded?: ReactNode;
}

function agentSubline(state: AgentSetupState): string {
  switch (state.status) {
    case "checking":
      return "Checking…";
    case "ready":
      return state.detail ?? "Signed in";
    case "signIn":
      return state.reason === "failed"
        ? "Sign-in didn't finish · try again"
        : state.reason === "expired"
          ? "Installed · your session expired"
          : "Installed · not signed in";
    case "signingIn":
      return "Finish signing in below";
    case "install":
      return "Not installed";
    case "update":
      return state.detail ?? "Update needed";
    case "installing":
      return "Installing…";
    case "installFailed":
      return state.message;
    case "unknown":
      return state.message ?? "Couldn't check this agent";
  }
}

interface AgentRowHandlers {
  onSignIn: (id: string) => void;
  onInstall: (id: string) => void;
  onViewInstallLog: (id: string) => void;
  onCancelSignIn: (id: string) => void;
}

function AgentRow({
  agent,
  onSignIn,
  onInstall,
  onViewInstallLog,
  onCancelSignIn,
  hideIdentity = false,
  nested = false,
}: AgentRowHandlers & {
  agent: OnboardingAgent;
  hideIdentity?: boolean;
  nested?: boolean;
}) {
  const { state } = agent;

  return (
    <li
      className={nested ? "px-4 py-2" : "px-4 py-3.5"}
      data-agent-id={agent.id}
    >
      <div className={cn("flex items-center gap-3", nested && "pl-13")}>
        {hideIdentity ? null : (
          <span
            className={cn(
              "flex shrink-0 items-center justify-center border border-border-hairline bg-surface-recessed",
              nested ? "size-8 rounded-md" : "size-10 rounded-lg",
            )}
          >
            <ProviderIcon
              providerKind="agent"
              provider={agent.provider}
              className={cn(
                nested ? "size-4" : "size-5",
                state.status === "install" && "text-muted-foreground",
              )}
            />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {hideIdentity ? null : (
            <span className="text-sm font-medium">{agent.name}</span>
          )}
          <span
            className={cn(
              "truncate text-xs text-muted-foreground",
              state.status === "installFailed" && "text-destructive-text",
            )}
          >
            {agentSubline(state)}
          </span>
        </div>
        {state.status === "checking" || state.status === "installing" ? (
          <Icon
            name="Spinner"
            aria-hidden
            className="size-4 animate-spin text-muted-foreground"
          />
        ) : null}
        {state.status === "ready" ? (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-success/12 py-1 pl-1.5 pr-2.5 text-xs font-medium text-success-foreground">
            <Icon name="CircleCheck" aria-hidden className="size-3.5" />
            Ready
          </span>
        ) : null}
        {state.status === "signIn" && state.canSignIn ? (
          <Button size="sm" onClick={() => onSignIn(agent.id)}>
            Sign in
          </Button>
        ) : null}
        {state.status === "installFailed" ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onViewInstallLog(agent.id)}
          >
            View log
          </Button>
        ) : null}
        {(state.status === "install" ||
          state.status === "update" ||
          state.status === "installFailed") &&
        state.canInstall ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onInstall(agent.id)}
          >
            <Icon name="Download" aria-hidden />
            {state.status === "installFailed"
              ? "Retry"
              : state.status === "update"
                ? "Update"
                : "Install"}
          </Button>
        ) : null}
        {state.status === "signingIn" ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onCancelSignIn(agent.id)}
          >
            Cancel
          </Button>
        ) : null}
      </div>
      {nested && agent.expanded ? (
        <div className="sm:pl-13">{agent.expanded}</div>
      ) : (
        agent.expanded
      )}
    </li>
  );
}

interface AgentStepProps extends AgentRowHandlers {
  machineName: string | null;
  agents: readonly OnboardingAgent[] | null;
  onRecheck: () => void;
  choices?: readonly OnboardingProviderChoice[];
  onToggleProvider?: (id: OnboardingProviderId, enabled: boolean) => void;
}

export interface OnboardingProviderChoice {
  id: OnboardingProviderId;
  name: string;
  selected: boolean;
  disabled: boolean;
  detail: string;
  provider: ExperimentalProviderIconProps["provider"];
  agents: readonly OnboardingAgent[];
}

export function AgentStep({
  machineName,
  agents,
  onRecheck,
  choices,
  onToggleProvider,
  ...rowHandlers
}: AgentStepProps) {
  const additionalAgents =
    choices === undefined
      ? []
      : (agents ?? []).filter(
          (agent) =>
            !ONBOARDING_PROVIDERS.some((provider) =>
              matchesOnboardingProvider(provider.id, agent.id),
            ),
        );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon name="Laptop" aria-hidden className="size-3.5" />
        <span className="min-w-0 flex-1 truncate">
          {machineName === null
            ? "Waiting for this computer to connect…"
            : `On ${machineName}`}
        </span>
        {machineName === null ? null : (
          <button
            type="button"
            onClick={onRecheck}
            className="flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Icon
              name="ArrowReloadHorizontal"
              aria-hidden
              className="size-3.5"
            />
            Check again
          </button>
        )}
      </div>
      {choices !== undefined ? (
        <ul className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          {choices.map((choice) => (
            <li key={choice.id}>
              <div className="flex items-center gap-3 px-4 py-3.5">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border-hairline bg-surface-recessed">
                  <ProviderIcon
                    providerKind="agent"
                    provider={choice.provider}
                    className="size-5"
                  />
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm font-medium">{choice.name}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {choice.detail}
                  </span>
                </div>
                <Switch
                  aria-label={`Enable ${choice.name}`}
                  checked={choice.selected}
                  disabled={choice.disabled}
                  onCheckedChange={(enabled) =>
                    onToggleProvider?.(choice.id, enabled)
                  }
                />
              </div>
              {choice.selected && choice.agents.length > 0 ? (
                <ul className="-mt-1.5 pb-2">
                  {choice.agents.map((agent) => (
                    <AgentRow
                      key={agent.id}
                      agent={agent}
                      hideIdentity={choice.id !== "acp"}
                      nested
                      {...rowHandlers}
                    />
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      ) : agents === null ? (
        <ul className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          {[0, 1, 2].map((index) => (
            <li key={index} className="flex items-center gap-3 px-4 py-3.5">
              <span className="size-10 rounded-lg bg-state-hover" />
              <span className="flex flex-1 flex-col gap-1.5">
                <span className="h-3 w-28 rounded-sm bg-state-hover" />
                <span className="h-2.5 w-40 rounded-sm bg-state-hover" />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          {agents.map((agent) => (
            <AgentRow key={agent.id} agent={agent} {...rowHandlers} />
          ))}
        </ul>
      )}
      {additionalAgents.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">Other providers</p>
          <ul className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card shadow-xs">
            {additionalAgents.map((agent) => (
              <AgentRow key={agent.id} agent={agent} {...rowHandlers} />
            ))}
          </ul>
        </div>
      ) : null}
      {choices === undefined ? (
        <p className="text-xs text-muted-foreground">
          Don't see your agent? Omnyo picks up other ACP agents, such as
          opencode, once they are installed.
        </p>
      ) : null}
    </div>
  );
}

interface AgentSignInGuideProps {
  agentName: string;
  guide: SignInGuide | null;
  code: string;
  codeSubmitted: boolean;
  terminalVisible: boolean;
  terminal: ReactNode;
  onCodeChange: (code: string) => void;
  onSubmitCode: () => void;
  onOpenUrl: (url: string) => void;
  onCopy: (text: string) => void;
  onToggleTerminal: () => void;
  alternateLabel: string | null;
  onUseAlternate: () => void;
}

export function AgentSignInGuide({
  agentName,
  guide,
  code,
  codeSubmitted,
  terminalVisible,
  terminal,
  onCodeChange,
  onSubmitCode,
  onOpenUrl,
  onCopy,
  onToggleTerminal,
  alternateLabel,
  onUseAlternate,
}: AgentSignInGuideProps) {
  const url = guide?.url ?? null;
  const userCode = guide?.userCode ?? null;
  const acceptsPastedCode = guide?.acceptsPastedCode ?? false;

  return (
    <div className="mt-3 overflow-hidden rounded-md border border-border bg-surface-recessed">
      <div className="flex flex-col gap-3 p-3">
        {url === null ? (
          terminalVisible ? (
            <p className="text-xs text-muted-foreground">
              Sign in to {agentName} in the terminal below.
            </p>
          ) : (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Icon
                name="Spinner"
                aria-hidden
                className="size-3.5 animate-spin"
              />
              Starting {agentName} sign-in…
            </p>
          )
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {userCode !== null
                ? `Open the ${agentName} sign-in page and enter this code.`
                : acceptsPastedCode
                  ? `Sign in on the ${agentName} page, then paste the code it shows you.`
                  : `Finish signing in on the ${agentName} page.`}
            </p>
            {userCode === null ? null : (
              <div className="flex items-center justify-center gap-2 rounded-md border border-border bg-background px-3 py-3">
                <span
                  aria-label={`${agentName} sign-in code`}
                  className="select-all font-mono text-xl font-semibold tracking-widest"
                >
                  {userCode}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Copy sign-in code"
                  onClick={() => onCopy(userCode)}
                >
                  <Icon name="Copy" aria-hidden />
                </Button>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => onOpenUrl(url)}>
                Open sign-in page
                <Icon name="ExternalLink" aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                onClick={() => onCopy(url)}
              >
                <Icon name="Copy" aria-hidden />
                Copy link
              </Button>
            </div>
            {acceptsPastedCode && userCode === null ? (
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  onSubmitCode();
                }}
              >
                <input
                  value={code}
                  onChange={(event) => onCodeChange(event.target.value)}
                  aria-label={`${agentName} authorization code`}
                  placeholder="Paste the code here"
                  autoComplete="off"
                  spellCheck={false}
                  className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 font-mono text-xs outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  disabled={code.trim().length === 0}
                >
                  Complete
                </Button>
              </form>
            ) : null}
          </>
        )}
      </div>
      {terminalVisible ? (
        <div className="h-48 border-t border-border-hairline">{terminal}</div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-hairline px-3 py-2 text-xs text-muted-foreground">
        <span className="flex min-w-[12rem] flex-1 items-center gap-2">
          <Icon
            name="Spinner"
            aria-hidden
            className="size-3.5 shrink-0 animate-spin"
          />
          <span className="text-pretty">
            {codeSubmitted
              ? "Finishing sign-in…"
              : "Omnyo continues on its own as soon as you're signed in."}
          </span>
        </span>
        <span className="ml-auto flex shrink-0 gap-3">
          {alternateLabel === null ? null : (
            <button
              type="button"
              onClick={onUseAlternate}
              className="rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {alternateLabel}
            </button>
          )}
          <button
            type="button"
            onClick={onToggleTerminal}
            className="rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {terminalVisible ? "Hide terminal" : "Show terminal"}
          </button>
        </span>
      </div>
    </div>
  );
}

export interface OnboardingRepo {
  id: string;
  name: string;
  path: string;
  lastActive: string;
  remote: string | null;
  added: boolean;
}

type ProjectsStepStatus =
  | { kind: "scanning" }
  | { kind: "error"; message: string }
  | { kind: "results"; truncated: boolean };

interface ProjectsStepProps {
  status: ProjectsStepStatus;
  repos: readonly OnboardingRepo[];
  selectedIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onAddFolder: () => void;
  onRetry: () => void;
  /** While projects are being created the selection is fixed. */
  busy?: boolean;
}

export function ProjectsStep({
  status,
  repos,
  selectedIds,
  onToggle,
  onSelectAll,
  onSelectNone,
  onAddFolder,
  onRetry,
  busy = false,
}: ProjectsStepProps) {
  if (status.kind === "scanning") {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Icon name="Spinner" aria-hidden className="size-3.5 animate-spin" />
          Looking for git repos you've touched recently…
        </div>
        <ul className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          {[0, 1, 2, 3].map((index) => (
            <li key={index} className="flex items-center gap-3 px-4 py-3">
              <span className="size-4 rounded-sm bg-state-hover" />
              <span className="flex h-9 flex-1 flex-col justify-center gap-1.5">
                <span className="h-3 w-32 rounded-sm bg-state-hover" />
                <span className="h-2.5 w-56 rounded-sm bg-state-hover" />
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (status.kind === "error" || repos.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
        <Icon
          name="FolderGit"
          aria-hidden
          className="size-6 text-muted-foreground"
        />
        <p className="text-sm text-muted-foreground">
          {status.kind === "error"
            ? status.message
            : "Omnyo didn't find any recent git repos."}
        </p>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={onRetry}>
            {status.kind === "error" ? "Try again" : "Scan again"}
          </Button>
          <Button size="sm" variant="outline" onClick={onAddFolder}>
            <Icon name="FolderPlus" aria-hidden />
            Choose a folder
          </Button>
        </div>
      </div>
    );
  }

  const selectableCount = repos.filter((repo) => !repo.added).length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">
          {selectedIds.size} of {selectableCount} selected
        </span>
        <button
          type="button"
          className="enabled:hover:text-foreground disabled:opacity-50"
          disabled={busy}
          onClick={onSelectAll}
        >
          Select all
        </button>
        <button
          type="button"
          className="enabled:hover:text-foreground disabled:opacity-50"
          disabled={busy}
          onClick={onSelectNone}
        >
          Select none
        </button>
      </div>
      <ul className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        {repos.map((repo) => (
          <li key={repo.id}>
            <label
              className={cn(
                "flex items-center gap-3 px-4 py-3",
                repo.added
                  ? "text-muted-foreground"
                  : busy
                    ? null
                    : "cursor-pointer hover:bg-state-hover",
              )}
            >
              <Checkbox
                checked={repo.added || selectedIds.has(repo.id)}
                disabled={repo.added || busy}
                onCheckedChange={() => onToggle(repo.id)}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="max-w-full shrink-0 truncate text-sm font-medium">
                    {repo.name}
                  </span>
                  {repo.remote ? (
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {repo.remote}
                    </span>
                  ) : null}
                </span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {repo.path}
                </span>
              </span>
              <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                {repo.added ? "Already added" : repo.lastActive}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {status.truncated ? (
        <p className="text-xs text-muted-foreground">
          The scan ran out of time, so some repos may be missing.
        </p>
      ) : null}
      <button
        type="button"
        onClick={onAddFolder}
        disabled={busy}
        className="-ml-2 flex items-center gap-2 self-start rounded-md px-2 py-1 text-xs text-muted-foreground enabled:hover:bg-state-hover enabled:hover:text-foreground disabled:opacity-50"
      >
        <Icon name="FolderPlus" aria-hidden className="size-3.5" />
        Add a folder that isn't listed
      </button>
    </div>
  );
}

export function GitCleanupOffer(
  props:
    | { state: "ready" | "saving"; onEnable: () => void; onDecline: () => void }
    | { state: "unavailable"; onRetry: () => void },
) {
  if (props.state === "unavailable")
    return (
      <div
        role="alert"
        className="flex items-center justify-between gap-3 text-xs text-muted-foreground"
      >
        Couldn't check automatic Git cleanup settings.
        <Button size="sm" variant="outline" onClick={props.onRetry}>
          Try again
        </Button>
      </div>
    );

  const busy = props.state === "saving";

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">Clean up after GitHub merges?</h2>
        <p className="text-pretty text-xs text-muted-foreground">
          Omnyo can automatically delete merged local branches and their clean,
          unused worktrees after verifying a merge into the default branch. This
          applies to all projects unless you set exceptions in Storage &amp;
          retention.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={props.onEnable}
        >
          {busy ? "Enabling…" : "Enable cleanup"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={props.onDecline}
        >
          Not now
        </Button>
      </div>
    </section>
  );
}

export function ArchiveStorageCleanupOffer(
  props:
    | { state: "ready" | "saving"; onEnable: () => void; onDecline: () => void }
    | { state: "unavailable"; onRetry: () => void },
) {
  if (props.state === "unavailable")
    return (
      <div
        role="alert"
        className="flex items-center justify-between gap-3 text-xs text-muted-foreground"
      >
        Couldn't check automatic archive cleanup.
        <Button size="sm" variant="outline" onClick={props.onRetry}>
          Retry
        </Button>
      </div>
    );

  const busy = props.state === "saving";

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">
          Delete thread files when archiving?
        </h2>
        <p className="text-pretty text-xs text-muted-foreground">
          Omnyo can automatically remove saved thread files when you archive a
          chat to keep disk usage low. Pinned and shelved chats are kept, and
          you can change this anytime in Storage &amp; retention.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={props.onEnable}
        >
          {busy ? "Turning on…" : "Turn on"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={props.onDecline}
        >
          Not now
        </Button>
      </div>
    </section>
  );
}

export interface OnboardingPluginRow {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  enabled: boolean;
  pending: boolean;
}

export interface OnboardingPluginSection {
  id: string;
  label: string;
  plugins: readonly OnboardingPluginRow[];
}

function OnboardingPluginTile({
  plugin,
  onToggle,
}: {
  plugin: OnboardingPluginRow;
  onToggle: (id: string, enabled: boolean) => void;
}) {
  return (
    <label
      title={plugin.description ?? undefined}
      className={cn(
        "flex min-w-0 cursor-pointer items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 shadow-xs hover:bg-state-hover",
        plugin.pending && "cursor-progress",
      )}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border-hairline bg-surface-recessed">
        <PluginIcon
          pluginId={plugin.id}
          icon={plugin.icon}
          className="size-4 text-subtle-foreground"
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "text-pretty text-sm font-medium [overflow-wrap:anywhere]",
            !plugin.enabled && "text-muted-foreground",
          )}
        >
          {plugin.name}
        </span>
        {plugin.description === null ? null : (
          <span className="line-clamp-2 text-pretty text-xs text-muted-foreground">
            {plugin.description}
          </span>
        )}
      </span>
      {plugin.pending ? (
        <Icon
          name="Spinner"
          aria-hidden
          className="size-3.5 shrink-0 animate-spin text-muted-foreground"
        />
      ) : null}
      <Switch
        checked={plugin.enabled}
        disabled={plugin.pending}
        onCheckedChange={(next) => onToggle(plugin.id, next)}
        aria-label={`${plugin.name} on`}
      />
    </label>
  );
}

export function OnboardingPluginSections({
  sections,
  compact = false,
  onToggle,
}: {
  sections: readonly OnboardingPluginSection[] | null;
  compact?: boolean;
  onToggle: (id: string, enabled: boolean) => void;
}) {
  const [activeCategory, setActiveCategory] = useState<string>("all");

  if (sections === null) {
    return (
      <div className="flex flex-col gap-2">
        <span className="flex h-4 items-center">
          <span className="h-2.5 w-12 rounded-sm bg-state-hover" />
        </span>
        <div
          className={cn("grid gap-2", compact ? "grid-cols-1" : "grid-cols-2")}
        >
          {Array.from({ length: 6 }, (_, index) => (
            <div
              key={index}
              className="flex items-center gap-3 rounded-xl border border-border px-3 py-2"
            >
              <span className="size-8 shrink-0 rounded-lg bg-state-hover" />
              <span className="flex flex-1 flex-col gap-1">
                <span className="h-3 w-24 rounded-sm bg-state-hover" />
                <span className="h-2.5 w-32 max-w-full rounded-sm bg-state-hover" />
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const visibleSections =
    activeCategory === "all"
      ? sections
      : sections.filter((section) => section.id === activeCategory);

  const visiblePlugins = visibleSections.flatMap((section) => section.plugins);

  return (
    <div className="flex flex-col gap-3">
      <div
        role="tablist"
        aria-label="Plugin categories"
        className="flex flex-wrap items-center gap-1.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeCategory === "all"}
          onClick={() => setActiveCategory("all")}
          className={cn(
            "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
            activeCategory === "all"
              ? "border-foreground bg-foreground text-background"
              : "border-border text-muted-foreground hover:text-foreground",
          )}
        >
          All
        </button>
        {sections.map((section) => (
          <button
            key={section.id}
            type="button"
            role="tab"
            aria-selected={activeCategory === section.id}
            onClick={() => setActiveCategory(section.id)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
              activeCategory === section.id
                ? "border-foreground bg-foreground text-background"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {section.label}
          </button>
        ))}
      </div>
      <div
        className={cn(
          "grid max-h-[250px] gap-2 overflow-y-auto pr-1",
          compact ? "grid-cols-1" : "grid-cols-2",
        )}
      >
        {visiblePlugins.map((plugin) => (
          <OnboardingPluginTile
            key={plugin.id}
            plugin={plugin}
            onToggle={onToggle}
          />
        ))}
      </div>
    </div>
  );
}

export interface OnboardingStarterCard {
  id: string;
  name: string;
  description: string;
  scheduleLabel: string;
  icon: IconName;
  enabled: boolean;
  pending: boolean;
}

export type OnboardingSentryCard =
  | { status: "hidden" }
  | {
      status: "detected";
      projectName: string;
      open: boolean;
      setup: ReactNode;
    };

interface AutomationsStepProps {
  projects: readonly { id: string; name: string }[];
  projectId: string | null;
  agentName: string | null;
  modelOptions?: readonly { id: string; label: string }[];
  selectedModel?: string | null;
  onSelectModel?: (model: string) => void;
  onAddProjectFolder?: () => void;
  addingProject?: boolean;
  starters: readonly OnboardingStarterCard[];
  sentry: OnboardingSentryCard;
  contentFeedQueued: boolean;
  onSelectProject: (id: string) => void;
  onToggleStarter: (id: string, enabled: boolean) => void;
  onToggleSentrySetup: () => void;
  onToggleContentFeed: (queued: boolean) => void;
}

function AutomationRow({
  icon,
  title,
  badge,
  description,
  muted = false,
  action,
  children,
}: {
  icon: IconName;
  title: string;
  badge?: string;
  description: ReactNode;
  muted?: boolean;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="px-4 py-3.5">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border-hairline bg-surface-recessed">
          <Icon
            name={icon}
            aria-hidden
            className="size-5 text-subtle-foreground"
          />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span
              className={cn(
                "truncate text-sm font-medium",
                muted && "text-muted-foreground",
              )}
            >
              {title}
            </span>
            {badge === undefined ? null : (
              <span className="min-w-0 max-w-full truncate rounded-full border border-border-hairline px-2 py-0.5 text-2xs text-muted-foreground">
                {badge}
              </span>
            )}
          </span>
          <span className="text-pretty text-xs text-muted-foreground">
            {description}
          </span>
        </div>
        {action}
      </div>
      {children}
    </li>
  );
}

export function AutomationsStep({
  projects,
  projectId,
  agentName,
  modelOptions = [],
  selectedModel = null,
  onSelectModel,
  onAddProjectFolder,
  addingProject = false,
  starters,
  sentry,
  contentFeedQueued,
  onSelectProject,
  onToggleStarter,
  onToggleSentrySetup,
  onToggleContentFeed,
}: AutomationsStepProps) {
  const project = projects.find((entry) => entry.id === projectId) ?? null;

  const blocked =
    project === null
      ? "Add a project to schedule these."
      : agentName === null
        ? "Connect an agent to schedule these."
        : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Icon name="Folder" aria-hidden className="size-3.5" />
        {project === null ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>Add a project folder to schedule these.</span>
            {onAddProjectFolder ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={addingProject}
                onClick={onAddProjectFolder}
              >
                {addingProject ? "Adding…" : "Add project folder"}
              </Button>
            ) : null}
          </div>
        ) : (
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span>Runs in</span>
            {projects.length > 1 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Choose automation project"
                    className="flex items-center gap-0.5 rounded-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {project.name}
                    <Icon name="ChevronDown" aria-hidden className="size-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="w-56"
                  data-onboarding-automation-project-menu=""
                >
                  {projects.map((entry) => (
                    <DropdownMenuItem
                      key={entry.id}
                      onSelect={() => onSelectProject(entry.id)}
                    >
                      {entry.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <span className="font-medium text-foreground">
                {project.name}
              </span>
            )}
            {agentName === null ? null : <span>with {agentName}</span>}
            {modelOptions.length > 1 && onSelectModel ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Choose automation model"
                    className="inline-flex items-center gap-0.5 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {modelOptions.find((m) => m.id === selectedModel)?.label ??
                      selectedModel ??
                      "Select model"}
                    <Icon name="ChevronDown" aria-hidden className="size-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="w-56"
                  data-onboarding-automation-model-menu=""
                >
                  {modelOptions.map((option) => (
                    <DropdownMenuItem
                      key={option.id}
                      onSelect={() => onSelectModel(option.id)}
                    >
                      {option.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </span>
        )}
      </div>
      <ul className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        {starters.map((starter) => (
          <AutomationRow
            key={starter.id}
            icon={starter.icon}
            title={starter.name}
            description={
              <>
                {starter.description}{" "}
                <span className="whitespace-nowrap">
                  {starter.scheduleLabel}.
                </span>
              </>
            }
            muted={blocked !== null}
            action={
              <span className="flex shrink-0 items-center gap-2">
                <Icon
                  name="Spinner"
                  aria-hidden
                  className={cn(
                    "size-3.5 animate-spin text-muted-foreground",
                    !starter.pending && "invisible max-sm:hidden",
                  )}
                />
                <Switch
                  checked={starter.enabled}
                  disabled={blocked !== null || starter.pending}
                  onCheckedChange={(next) => onToggleStarter(starter.id, next)}
                  aria-label={`Schedule ${starter.name}`}
                />
              </span>
            }
          />
        ))}
        {sentry.status === "detected" ? (
          <AutomationRow
            icon="Bug"
            title="Fix Sentry errors"
            badge={`${sentry.projectName} uses Sentry`}
            description="Investigates new errors and prepares reviewed fixes."
            action={
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={onToggleSentrySetup}
              >
                {sentry.open ? "Hide" : "Connect"}
              </Button>
            }
          >
            {sentry.open ? (
              <div className="mt-3 rounded-md border border-border p-3">
                {sentry.setup}
              </div>
            ) : null}
          </AutomationRow>
        ) : null}
        <AutomationRow
          icon="News01"
          title="Weekly Content Feed"
          description={
            contentFeedQueued
              ? "Its setup opens when you finish."
              : "Seven reviewed drafts a week from your product facts."
          }
          action={
            <Switch
              checked={contentFeedQueued}
              onCheckedChange={onToggleContentFeed}
              aria-label="Set up Weekly Content Feed when setup finishes"
            />
          }
        />
      </ul>
      {blocked === null ? null : (
        <p className="text-xs text-muted-foreground">{blocked}</p>
      )}
    </div>
  );
}

function CopyableLine({
  value,
  label = "Copy address",
  onCopy,
}: {
  value: string;
  label?: string;
  onCopy: (value: string) => void;
}) {
  return (
    <div className="mt-3 flex items-center gap-2 rounded-md border border-border bg-surface-recessed py-1 pl-3 pr-1">
      <code className="min-w-0 flex-1 truncate font-mono text-xs">{value}</code>
      <Button
        variant="ghost"
        size="sm"
        aria-label={label}
        onClick={() => onCopy(value)}
      >
        <Icon name="Copy" aria-hidden />
      </Button>
    </div>
  );
}

interface DeviceRowProps {
  icon: IconName;
  title: string;
  description: string;
  action: ReactNode;
  children?: ReactNode;
}

function DeviceRow({
  icon,
  title,
  description,
  action,
  children,
}: DeviceRowProps) {
  return (
    <li className="px-4 py-3.5">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border-hairline bg-surface-recessed max-sm:hidden">
          <Icon
            name={icon}
            aria-hidden
            className="size-5 text-subtle-foreground"
          />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium">{title}</span>
          <span className="text-pretty text-xs text-muted-foreground">
            {description}
          </span>
        </div>
        {action}
      </div>
      {children ? <div className="sm:pl-13">{children}</div> : null}
    </li>
  );
}

export type OnboardingConnectState =
  | { status: "on"; url: string }
  | { status: "off" }
  | { status: "unavailable" };

interface DevicesStepProps {
  connect: OnboardingConnectState;
  connectSetup: ReactNode;
  connectSetupOpen: boolean;
  otherMachineCount: number;
  onToggleConnectSetup: () => void;
  onCopyConnectUrl: (url: string) => void;
  onAddMachine: () => void;
}

export function DevicesStep({
  connect,
  connectSetup,
  connectSetupOpen,
  otherMachineCount,
  onToggleConnectSetup,
  onCopyConnectUrl,
  onAddMachine,
}: DevicesStepProps) {
  return (
    <ul className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card shadow-xs">
      {connect.status === "unavailable" ? null : (
        <DeviceRow
          icon="Smartphone"
          title="Open Omnyo from any browser"
          description="Omnyo connect gives this Omnyo a private address that only you can open."
          action={
            connect.status === "on" ? (
              <span className="flex shrink-0 items-center gap-1 rounded-full bg-success/12 py-1 pl-1.5 pr-2.5 text-xs font-medium text-success-foreground">
                <Icon name="CircleCheck" aria-hidden className="size-3.5" />
                On
              </span>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={onToggleConnectSetup}
              >
                {connectSetupOpen ? "Hide" : "Set up"}
              </Button>
            )
          }
        >
          {connect.status === "on" ? (
            <CopyableLine value={connect.url} onCopy={onCopyConnectUrl} />
          ) : connectSetupOpen ? (
            <div className="mt-3 rounded-md border border-border p-3">
              {connectSetup}
            </div>
          ) : null}
        </DeviceRow>
      )}
      <DeviceRow
        icon="ComputerCloud"
        title="Add another machine"
        description={
          otherMachineCount > 0
            ? `${otherMachineCount} other ${otherMachineCount === 1 ? "machine is" : "machines are"} already connected. Add more to run agents on a server, a desktop, or a cloud box.`
            : "Run agents on a server, a desktop, or a cloud box and steer them all from here."
        }
        action={
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={onAddMachine}
          >
            Add machine
          </Button>
        }
      />
    </ul>
  );
}

export interface TeamChatStepProps {
  connect: OnboardingConnectState;
  connectSetup: ReactNode;
  connectSetupOpen: boolean;
  workspaceName: string;
  hasTeam: boolean;
  teamChatEnabled: boolean;
  inviteUrl: string | null;
  slackImportQueued: boolean;
  busy: boolean;
  error: string | null;
  onToggleConnectSetup: () => void;
  onToggleTeamChat: (enabled: boolean) => void;
  onWorkspaceNameChange: (name: string) => void;
  onEnableTeamChatAndInvite: () => void;
  onCopyInviteUrl: (url: string) => void;
  onOpenSlackImportNow: () => void;
}

export function TeamChatStep({
  connect,
  connectSetup,
  connectSetupOpen,
  workspaceName,
  hasTeam,
  teamChatEnabled,
  inviteUrl,
  slackImportQueued,
  busy,
  error,
  onToggleConnectSetup,
  onToggleTeamChat,
  onWorkspaceNameChange,
  onEnableTeamChatAndInvite,
  onCopyInviteUrl,
  onOpenSlackImportNow,
}: TeamChatStepProps) {
  return (
    <div className="space-y-3">
      <ul className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <DeviceRow
          icon="MessageSquare"
          title="Enable Team Chat"
          description="Channels, direct messages, threads, and shared agent chats for your team. Off by default for solo use."
          action={
            <Switch
              checked={teamChatEnabled}
              disabled={busy}
              aria-label="Enable Team Chat"
              onCheckedChange={onToggleTeamChat}
            />
          }
        />
        <DeviceRow
          icon="Users"
          title="Invite your team"
          description="Share this Omnyo workspace with teammates over GitHub."
          action={
            teamChatEnabled && (inviteUrl !== null || hasTeam) ? (
              <span className="flex shrink-0 items-center gap-1 rounded-full bg-success/12 py-1 pl-1.5 pr-2.5 text-xs font-medium text-success-foreground">
                <Icon name="CircleCheck" aria-hidden className="size-3.5" />
                Ready
              </span>
            ) : connect.status === "off" ? (
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={onToggleConnectSetup}
              >
                {connectSetupOpen ? "Hide" : "Set up Connect"}
              </Button>
            ) : null
          }
        >
          {connect.status === "on" ? (
            <div className="mt-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={workspaceName}
                  onChange={(event) =>
                    onWorkspaceNameChange(event.target.value)
                  }
                  placeholder="Workspace name"
                  aria-label="Workspace name"
                  className="h-8 min-w-[160px] flex-1"
                  disabled={busy}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={onEnableTeamChatAndInvite}
                >
                  {teamChatEnabled
                    ? "Create invite link"
                    : "Enable Team Chat & create invite"}
                </Button>
              </div>
              {inviteUrl !== null ? (
                <CopyableLine
                  value={inviteUrl}
                  label="Copy invite link"
                  onCopy={onCopyInviteUrl}
                />
              ) : null}
            </div>
          ) : connect.status === "off" ? (
            <>
              <p className="mt-2 text-xs text-muted-foreground">
                Turn on Omnyo connect so teammates can sign in with GitHub.
              </p>
              {connectSetupOpen ? (
                <div className="mt-3 rounded-md border border-border p-3">
                  {connectSetup}
                </div>
              ) : null}
            </>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              {`Enable the Connect plugin in Settings\u00a0→\u00a0Plugins so teammates can sign in with GitHub.`}
            </p>
          )}
        </DeviceRow>
        <DeviceRow
          icon="ExternalLink"
          title="Import from Slack"
          description="Upload a Slack Workspace Export .zip to import active channels, threads, files, and team invites."
          action={
            slackImportQueued ? (
              <SuccessCheck label="Imported" />
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={onOpenSlackImportNow}
              >
                Import from Slack
              </Button>
            )
          }
        />
      </ul>
      {error !== null ? (
        <p className="text-xs text-destructive-text">{error}</p>
      ) : null}
    </div>
  );
}

export interface BrowserLoginChoice {
  key: string;
  browserName: string;
  profileName: string;
  icon: string | null;
}

export interface BrowserStepProps {
  selected: BrowserLoginChoice | null;
  choices: readonly BrowserLoginChoice[];
  selectedIsDefault: boolean;
  connected: boolean;
  error: string | null;
  disabled: boolean;
  /** Shown under the card until the browser is connected. */
  note?: ReactNode;
  /** Holds the card's place while the browsers are checked. */
  loading?: boolean;
  onSelect: (key: string) => void;
}

const BROWSER_CARD_CLASS =
  "flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3.5 shadow-xs";

const BROWSER_TILE_CLASS =
  "flex size-10 shrink-0 items-center justify-center rounded-lg border border-border-hairline bg-surface-recessed";

export function BrowserStep({
  selected,
  choices,
  selectedIsDefault,
  connected,
  error,
  disabled,
  note = null,
  loading = false,
  onSelect,
}: BrowserStepProps) {
  if (loading)
    return (
      <div aria-hidden className={BROWSER_CARD_CLASS}>
        <span className={BROWSER_TILE_CLASS} />
        <span className="flex h-9 flex-1 flex-col justify-center gap-1.5">
          <span className="h-3 w-32 rounded-sm bg-state-hover" />
          <span className="h-2.5 w-44 rounded-sm bg-state-hover" />
        </span>
      </div>
    );

  if (selected === null)
    return error ? (
      <p role="alert" className="text-sm text-destructive-text">
        {error}
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">
        No browser on this computer can share its logins yet.
      </p>
    );

  return (
    <div className="flex flex-col gap-3">
      <div className={BROWSER_CARD_CLASS}>
        <span className={BROWSER_TILE_CLASS}>
          <BrowserSourceIcon
            source={{
              name: selected.browserName,
              ...(selected.icon === null ? {} : { icon: selected.icon }),
            }}
            className="size-6 bg-transparent"
          />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{selected.browserName}</p>
          <p className="text-pretty text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {selected.profileName}
            {" · "}
            <span className={cn(connected && "text-success-foreground")}>
              {connected
                ? "Connected"
                : selectedIsDefault
                  ? "Your default browser"
                  : "Browser profile"}
            </span>
          </p>
        </div>
        {choices.length > 1 && !connected ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="ghost"
                className="shrink-0"
                disabled={disabled}
              >
                Change
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              {choices.map((choice) => (
                <DropdownMenuItem
                  key={choice.key}
                  onSelect={() => onSelect(choice.key)}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{choice.browserName}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {choice.profileName}
                    </span>
                  </span>
                  {choice.key === selected.key ? (
                    <Icon
                      name="Check"
                      aria-label="Selected"
                      className="ml-auto size-4 shrink-0"
                    />
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {note !== null && !connected ? (
        <p className="text-pretty text-xs text-muted-foreground">{note}</p>
      ) : null}
      {error ? <p className="text-sm text-destructive-text">{error}</p> : null}
    </div>
  );
}

export interface AnalyticsStepProps {
  buildDisabled?: boolean;
  error?: string | null;
}

export function AnalyticsStep({
  buildDisabled = false,
  error = null,
}: AnalyticsStepProps) {
  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <div className="flex items-center gap-3 px-4 py-3.5">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border-hairline bg-surface-recessed max-sm:hidden">
            <Icon
              name="Sparkles"
              aria-hidden
              className="size-5 text-subtle-foreground"
            />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm font-medium">Extended analytics</span>
            <span className="text-pretty text-xs text-muted-foreground">
              App usage, setups, settings, and prompts you enter in Customize
              Omnyo.
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2 border-t border-border-hairline bg-surface-recessed/50 px-4 py-2.5 text-xs text-muted-foreground">
          <Icon
            name="ShieldCheck"
            aria-hidden
            className="size-3.5 shrink-0 text-success-foreground"
          />
          <span>Doesn’t collect your agent chats or project files.</span>
        </div>
      </div>
      <p className="text-pretty text-xs text-muted-foreground">
        Anonymous usage counts and crash reports are on by default. Change
        anytime in Settings → General.
      </p>
      {buildDisabled ? (
        <p className="text-xs text-muted-foreground">
          Analytics collection is off in this build.
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function OnboardingSlackImportDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-onboarding-slack-dialog=""
        className="max-h-[85dvh] max-w-2xl overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Import from Slack</DialogTitle>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}
