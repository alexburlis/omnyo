import { describe, expect, it } from "vitest";
import {
  ONBOARDING_STEPS,
  adjacentOnboardingStep,
  onboardingSteps,
  resolveAgentSetupState,
  type OnboardingMode,
  type OnboardingStepId,
} from "./onboarding-model";
import {
  initialOnboardingProviderSelected,
  onboardingProviderChanges,
} from "./provider-selection";

type Entry = "first_run" | "replay";

type Platform = "macos" | "linux" | "windows" | "web";

type Role = "owner" | "member";

type ConfigState = "ok" | "error" | "pending";

type PluginsState = "loaded" | "pending" | "error";

type AgentSetup = "ready" | "unauthed" | "pooled_unauthed";

type BrowserState =
  | "unconnected"
  | "already_connected"
  | "loading_hang"
  | "connect_ok"
  | "connect_fail_skip_ok"
  | "connect_fail_skip_fail";

type StorageRpc = "ok" | "pending" | "fail_all" | "partial_stale_rev";

type AnalyticsState =
  | "effective_false_ok"
  | "effective_true_fail"
  | "build_disabled";

type UpdateSettingsOnClose = "ok" | "fail";

interface EnvProfile {
  name: string;
  entry: Entry;
  platform: Platform;
  role: Role;
  configState: ConfigState;
  hostConnected: boolean;
  pluginsState: PluginsState;
  agentSetup: AgentSetup;
  existingServers: 0 | 1;
  browserState: BrowserState;
  storageRpc: StorageRpc;
  analyticsState: AnalyticsState;
  updateSettingsOnClose: UpdateSettingsOnClose;
}

type AccountPhase =
  | "idle"
  | "signing-in"
  | "choose-mode"
  | "linking"
  | "linked"
  | "error";

interface State {
  screen: "loading" | "loading_error" | "onboarding" | "app_shell";
  mode: OnboardingMode;
  step: OnboardingStepId;
  completedMask: number;
  localProgressSaved: boolean;
  signedInToAccount: boolean;
  accountAlreadyConnected: boolean;
  serverModeConnect: boolean;
  fdaGranted: boolean;
  browserConnected: boolean;
  browserSyncedOnBackend: boolean;
  browserFailedConnect: boolean;
  accountPhase: AccountPhase;
  accountInFlight: "none" | "signin" | "link-controller" | "link-worker";
  agentSetupApplied: boolean;
  agentSelected: boolean;
  agentAuthed: boolean;
  storageGitSaved: boolean;
  storageArchiveSaved: boolean;
  storageAttemptedError: boolean;
  analyticsSaveError: boolean;
  automationsEnabled: boolean;
  teamChatEnabled: boolean;
  teamChatExplicitlyEnabled: boolean;
  teamChatProvisionallyEnabled: boolean;
  teamChatInviteUrlPresent: boolean;
  slackImportQueued: boolean;
  contentFeedQueued: boolean;
}

const STEP_INDEX = new Map<OnboardingStepId, number>(
  ONBOARDING_STEPS.map((entry, index) => [entry.id, index]),
);

function stepBit(step: OnboardingStepId): number {
  return 1 << (STEP_INDEX.get(step) ?? 0);
}

function hasCompleted(mask: number, step: OnboardingStepId): boolean {
  return (mask & stepBit(step)) !== 0;
}

function visibleSteps(env: EnvProfile, s: State): readonly OnboardingStepId[] {
  const isDesktop = env.platform !== "web";
  const macosPermissions = env.platform === "macos";

  const browserLogins =
    isDesktop && (env.platform === "macos" || env.platform === "linux");

  const chatImporterEnabled = env.pluginsState !== "error";
  const teamChatAvailable = env.pluginsState !== "error";

  const automationsEnabled =
    env.pluginsState === "loaded" && s.automationsEnabled;

  return onboardingSteps({
    mode: s.mode,
    accountAlreadyConnected: s.accountAlreadyConnected,
    fullDiskAccessGranted:
      s.fdaGranted &&
      s.step !== "permissions" &&
      !hasCompleted(s.completedMask, "permissions"),
    browserAlreadyConnected:
      s.browserConnected &&
      s.step !== "browser" &&
      !hasCompleted(s.completedMask, "browser"),
    macosPermissions,
    browserLogins,
    chatImporterEnabled,
    automationsEnabled,
    teamChatAvailable,
    signedInToAccount: s.signedInToAccount,
    slackImported: s.slackImportQueued && s.step !== "team-chat",
  }).map((entry) => entry.id);
}

function adjacent(
  steps: readonly OnboardingStepId[],
  step: OnboardingStepId,
  direction: 1 | -1,
): OnboardingStepId | null {
  return adjacentOnboardingStep({
    steps: steps.map((id) => ({ id, label: id })),
    step,
    direction,
  });
}

function leaveStepLocalReset(s: State, nextStep: OnboardingStepId): State {
  return {
    ...s,
    step: nextStep,
    accountPhase:
      s.step === "account" && nextStep !== "account" ? "idle" : s.accountPhase,
    agentSetupApplied:
      s.step === "agent" && nextStep !== "agent" ? false : s.agentSetupApplied,
    browserFailedConnect:
      s.step === "browser" && nextStep !== "browser"
        ? false
        : s.browserFailedConnect,
  };
}

function applyAutoSkip(
  env: EnvProfile,
  state: State,
  events: string[],
  reason: "mount" | "fda" | "browser" | "back" | "other",
): State {
  let s = state;

  for (let guard = 0; guard < 16 && s.screen === "onboarding"; guard += 1) {
    const steps = visibleSteps(env, s);

    if (steps.length === 0 || steps.includes(s.step)) break;

    if (reason === "fda" && s.step === "permissions") {
      events.push("MID_STEP_AUTO_SKIP_YANK:permissions");
    }

    if (reason === "browser" && s.step === "browser") {
      events.push("MID_STEP_AUTO_SKIP_YANK:browser");
    }

    if (reason === "back") {
      events.push(`BACK_BOUNCE_AUTOSKIP:${s.step}`);
    }

    const fallback = adjacent(steps, s.step, 1) ?? steps[0];

    if (fallback === undefined || fallback === s.step) break;
    s = leaveStepLocalReset(s, fallback);
  }

  return s;
}

function initialState(env: EnvProfile): State {
  const base: State = {
    screen: "onboarding",
    mode: "standalone",
    step: "account",
    completedMask: 0,
    localProgressSaved: env.entry === "first_run",
    signedInToAccount: false,
    accountAlreadyConnected: false,
    serverModeConnect: false,
    fdaGranted: false,
    browserConnected: false,
    browserSyncedOnBackend: env.browserState === "already_connected",
    browserFailedConnect: false,
    accountPhase: "idle",
    accountInFlight: "none",
    agentSetupApplied: false,
    agentSelected: true,
    agentAuthed:
      env.agentSetup === "ready" || env.agentSetup === "pooled_unauthed",
    storageGitSaved: false,
    storageArchiveSaved: false,
    storageAttemptedError: false,
    analyticsSaveError: false,
    automationsEnabled: true,
    teamChatEnabled: false,
    teamChatExplicitlyEnabled: false,
    teamChatProvisionallyEnabled: false,
    teamChatInviteUrlPresent: false,
    slackImportQueued: false,
    contentFeedQueued: false,
  };

  if (env.role === "member") {
    return { ...base, screen: "app_shell", localProgressSaved: false };
  }

  if (env.configState === "pending") {
    return {
      ...base,
      screen: env.entry === "replay" ? "app_shell" : "loading",
      localProgressSaved: false,
    };
  }

  if (env.configState === "error") {
    return { ...base, screen: "app_shell", localProgressSaved: false };
  }

  return base;
}

function closeFlow(env: EnvProfile, s: State, aborted: boolean): State {
  const nextTeamChatEnabled =
    aborted && s.teamChatProvisionallyEnabled ? false : s.teamChatEnabled;

  if (env.updateSettingsOnClose === "fail") {
    return {
      ...s,
      screen: "onboarding",
      step: "account",
      mode: "standalone",
      teamChatEnabled: nextTeamChatEnabled,
      teamChatProvisionallyEnabled: false,
      slackImportQueued: aborted ? false : s.slackImportQueued,
      localProgressSaved: env.entry === "first_run",
    };
  }

  return {
    ...s,
    screen: "app_shell",
    teamChatEnabled: nextTeamChatEnabled,
    teamChatProvisionallyEnabled: false,
    slackImportQueued: aborted ? false : s.slackImportQueued,
    localProgressSaved: false,
  };
}

function stateKey(env: EnvProfile, s: State): string {
  if (s.screen === "app_shell") return "TERMINAL:app_shell";

  return [
    s.screen,
    s.mode,
    s.step,
    hasCompleted(s.completedMask, "permissions") ? 1 : 0,
    hasCompleted(s.completedMask, "browser") ? 1 : 0,
    s.localProgressSaved ? 1 : 0,
    s.signedInToAccount ? 1 : 0,
    s.accountAlreadyConnected ? 1 : 0,
    s.serverModeConnect ? 1 : 0,
    s.fdaGranted ? 1 : 0,
    s.browserConnected ? 1 : 0,
    s.browserSyncedOnBackend ? 1 : 0,
    s.browserFailedConnect ? 1 : 0,
    s.accountPhase,
    s.accountInFlight,
    s.agentSetupApplied ? 1 : 0,
    s.agentSelected ? 1 : 0,
    s.agentAuthed ? 1 : 0,
    env.storageRpc === "partial_stale_rev" && s.storageGitSaved ? 1 : 0,
    env.storageRpc === "partial_stale_rev" && s.storageArchiveSaved ? 1 : 0,
    s.storageAttemptedError ? 1 : 0,
    s.analyticsSaveError ? 1 : 0,
    s.automationsEnabled ? 1 : 0,
    s.teamChatEnabled ? 1 : 0,
    s.teamChatExplicitlyEnabled ? 1 : 0,
    s.teamChatProvisionallyEnabled ? 1 : 0,
    s.teamChatInviteUrlPresent ? 1 : 0,
    s.slackImportQueued ? 1 : 0,
    s.contentFeedQueued ? 1 : 0,
  ].join("|");
}

interface Transition {
  action: string;
  next: State;
  events: string[];
}

function getTransitions(
  env: EnvProfile,
  s: State,
  allowReload: boolean,
): Transition[] {
  const out: Transition[] = [];

  const push = (action: string, next: State, events: string[] = []) => {
    out.push({ action, next, events });
  };

  if (s.screen === "app_shell" || s.screen === "loading") {
    return out;
  }

  if (s.screen === "loading_error") {
    if (env.configState === "error") {
      push("TRY_AGAIN_CONFIG_ERROR", s);
      push("OPEN_OMNYO_ANYWAY", { ...s, screen: "app_shell" });
    } else if (env.configState === "ok") {
      push("TRY_AGAIN_CONFIG_OK", { ...s, screen: "onboarding" });
    }

    return out;
  }

  const steps = visibleSteps(env, s);
  const activeIndex = steps.indexOf(s.step);
  const prevStep = adjacent(steps, s.step, -1);
  const isDesktop = env.platform !== "web";
  const isOwner = env.role === "owner";

  const staticEvents: string[] = [];

  if (s.step === "agent" && activeIndex > 0 && prevStep === null) {
    staticEvents.push("MISSING_BACK_BUTTON:agent");
  }

  if (activeIndex === 0 && prevStep !== null) {
    staticEvents.push(`NOOP_BACK_BUTTON_ON_STEP_1:${s.step}`);
  }

  if (env.entry === "replay") {
    push("CLOSE_REPLAY", closeFlow(env, s, true), staticEvents);
  }

  for (let i = 0; i < activeIndex; i += 1) {
    const target = steps[i];

    if (target !== undefined) {
      push(
        `PROGRESS_PILL_BACK:${target}`,
        leaveStepLocalReset(s, target),
        staticEvents,
      );
    }
  }

  if (allowReload && s.localProgressSaved) {
    if (env.configState === "error") {
      push(
        "RELOAD",
        {
          ...s,
          screen: "loading_error",
          accountPhase: "idle",
          accountInFlight: "none",
          agentSetupApplied: false,
          browserFailedConnect: false,
          storageAttemptedError: false,
          analyticsSaveError: false,
        },
        staticEvents,
      );
    } else if (env.configState === "pending") {
      push(
        "RELOAD",
        {
          ...s,
          screen: "loading",
          accountPhase: "idle",
          accountInFlight: "none",
        },
        staticEvents,
      );
    } else {
      const reloaded = applyAutoSkip(
        env,
        {
          ...s,
          accountAlreadyConnected: s.serverModeConnect,
          browserConnected:
            env.browserState === "already_connected" ||
            s.browserSyncedOnBackend,
          browserFailedConnect: false,
          accountPhase: "idle",
          accountInFlight: "none",
          agentSetupApplied: false,
          storageAttemptedError: false,
          analyticsSaveError: false,
        },
        staticEvents,
        "mount",
      );

      push("RELOAD", reloaded, staticEvents);
    }
  }

  if (prevStep !== null) {
    let next = leaveStepLocalReset(s, prevStep);

    if (prevStep === "browser" && s.browserSyncedOnBackend) {
      next = { ...next, browserConnected: true };
      next = applyAutoSkip(env, next, staticEvents, "back");
    } else if (prevStep === "permissions" && s.fdaGranted) {
      next = applyAutoSkip(env, next, staticEvents, "back");
    }

    push("BACK", next, staticEvents);
  }

  if (s.accountInFlight === "signin") {
    if (s.step !== "account") {
      push("ASYNC_SIGNIN_RESOLVE_BG", { ...s, accountInFlight: "none" }, [
        ...staticEvents,
        "IN_FLIGHT_ACCOUNT_RACE:signin_resolved_after_leave",
      ]);
    } else if (env.existingServers > 0) {
      push(
        "GITHUB_SIGNIN_RESOLVE",
        {
          ...s,
          accountInFlight: "none",
          accountPhase: "choose-mode",
          signedInToAccount: true,
        },
        staticEvents,
      );
    } else {
      const target = adjacent(steps, "account", 1) ?? "agent";

      push(
        "GITHUB_SIGNIN_RESOLVE",
        leaveStepLocalReset(
          {
            ...s,
            accountInFlight: "none",
            accountPhase: "linked",
            signedInToAccount: true,
            completedMask: s.completedMask | stepBit("account"),
          },
          target,
        ),
        staticEvents,
      );
    }
  } else if (
    s.accountInFlight === "link-controller" ||
    s.accountInFlight === "link-worker"
  ) {
    const nextMode: OnboardingMode =
      s.accountInFlight === "link-controller"
        ? "controller-only"
        : "linked-worker";

    if (s.step !== "account") {
      push(
        "ASYNC_LINK_RESOLVE_BG",
        { ...s, accountInFlight: "none", serverModeConnect: true },
        [...staticEvents, "IN_FLIGHT_ACCOUNT_RACE:link_resolved_after_leave"],
      );
    } else {
      const linked: State = {
        ...s,
        accountInFlight: "none",
        accountPhase: "linked",
        signedInToAccount: true,
        accountAlreadyConnected: true,
        serverModeConnect: true,
        mode: nextMode,
        completedMask: s.completedMask | stepBit("account"),
      };

      const nextSteps = visibleSteps(env, linked);
      const target = nextSteps[0] ?? "interface";
      push("LINK_RESOLVE", leaveStepLocalReset(linked, target), staticEvents);
    }
  }

  switch (s.step) {
    case "account": {
      const busy =
        s.accountPhase === "signing-in" || s.accountPhase === "linking";

      if (
        !busy &&
        s.accountPhase !== "choose-mode" &&
        s.accountPhase !== "linked"
      ) {
        if (!isDesktop) {
          const target = adjacent(steps, "account", 1) ?? "agent";
          push(
            "GITHUB_SIGNIN_START",
            leaveStepLocalReset(s, target),
            staticEvents,
          );
        } else {
          push(
            "GITHUB_SIGNIN_START",
            { ...s, accountPhase: "signing-in", accountInFlight: "signin" },
            staticEvents,
          );
        }
      }

      if (s.accountPhase === "choose-mode") {
        push(
          "PICK_CONTROLLER_ONLY",
          {
            ...s,
            accountPhase: "linking",
            accountInFlight: "link-controller",
          },
          staticEvents,
        );
        push(
          "PICK_LINKED_WORKER",
          { ...s, accountPhase: "linking", accountInFlight: "link-worker" },
          staticEvents,
        );
      }

      if (
        !busy &&
        s.accountPhase !== "choose-mode" &&
        s.accountPhase !== "linked"
      ) {
        const target = adjacent(steps, "account", 1) ?? "agent";
        push(
          "CLICK_STANDALONE_LINK",
          leaveStepLocalReset(s, target),
          staticEvents,
        );
      }

      if (!busy) {
        const target = adjacent(steps, "account", 1) ?? "agent";
        push(
          "PRIMARY",
          leaveStepLocalReset(
            {
              ...s,
              completedMask: s.signedInToAccount
                ? s.completedMask | stepBit("account")
                : s.completedMask,
            },
            target,
          ),
          staticEvents,
        );
      }

      break;
    }

    case "agent": {
      if (env.pluginsState === "loaded") {
        push(
          "TOGGLE_PROVIDER",
          { ...s, agentSelected: !s.agentSelected, agentSetupApplied: false },
          staticEvents,
        );
      }

      if (!s.agentAuthed) {
        push("SIGN_IN_AGENT", { ...s, agentAuthed: true }, staticEvents);
      }

      const primaryDisabled =
        env.pluginsState !== "loaded" ||
        (s.agentSetupApplied && !s.agentAuthed && s.agentSelected);

      if (!primaryDisabled) {
        const canPass = !s.agentSelected || s.agentAuthed;

        if (canPass) {
          const target = adjacent(steps, "agent", 1) ?? "interface";
          push(
            "PRIMARY",
            leaveStepLocalReset(
              {
                ...s,
                completedMask: s.agentAuthed
                  ? s.completedMask | stepBit("agent")
                  : s.completedMask,
              },
              target,
            ),
            staticEvents,
          );
        } else {
          const ev = [...staticEvents];

          if (env.agentSetup === "pooled_unauthed") {
            ev.push("POOLER_CONTRADICTORY_GATE");
          }

          push("PRIMARY", { ...s, agentSetupApplied: true }, ev);
        }
      }

      const hasSecondary = s.agentSetupApplied || env.pluginsState !== "loaded";

      if (hasSecondary) {
        const target = adjacent(steps, "agent", 1) ?? "interface";
        push("SECONDARY", leaveStepLocalReset(s, target), staticEvents);
      }

      break;
    }

    case "interface": {
      const target = adjacent(steps, "interface", 1) ?? "analytics";
      push(
        "PRIMARY",
        leaveStepLocalReset(
          { ...s, completedMask: s.completedMask | stepBit("interface") },
          target,
        ),
        staticEvents,
      );
      break;
    }

    case "permissions": {
      if (!s.fdaGranted) {
        const ev = [...staticEvents];
        const next = applyAutoSkip(env, { ...s, fdaGranted: true }, ev, "fda");
        push("GRANT_FDA_EXTERNALLY", next, ev);
      }

      const target = adjacent(steps, "permissions", 1) ?? "projects";
      push(
        "PRIMARY",
        leaveStepLocalReset(
          {
            ...s,
            completedMask: s.fdaGranted
              ? s.completedMask | stepBit("permissions")
              : s.completedMask,
          },
          target,
        ),
        staticEvents,
      );
      break;
    }

    case "projects": {
      const target = adjacent(steps, "projects", 1) ?? "storage";

      if (env.hostConnected) {
        push(
          "PRIMARY",
          leaveStepLocalReset(
            { ...s, completedMask: s.completedMask | stepBit("projects") },
            target,
          ),
          staticEvents,
        );
      }

      push("SECONDARY", leaveStepLocalReset(s, target), staticEvents);
      break;
    }

    case "chats": {
      const target = adjacent(steps, "chats", 1) ?? "storage";
      push("PRIMARY", leaveStepLocalReset(s, target), staticEvents);
      break;
    }

    case "browser": {
      const target = adjacent(steps, "browser", 1) ?? "storage";

      if (env.browserState === "already_connected" && !s.browserConnected) {
        const ev = [...staticEvents];

        const next = applyAutoSkip(
          env,
          { ...s, browserConnected: true },
          ev,
          "browser",
        );

        push("BROWSER_SYNC_STATUS_ALREADY_CONNECTED", next, ev);
      }

      if (env.browserState !== "loading_hang" && !s.browserConnected) {
        if (env.browserState === "connect_ok") {
          push(
            "CONNECT_BROWSER",
            leaveStepLocalReset(
              {
                ...s,
                browserConnected: true,
                browserSyncedOnBackend: true,
                browserFailedConnect: false,
                completedMask: s.completedMask | stepBit("browser"),
              },
              target,
            ),
            staticEvents,
          );
        } else if (
          env.browserState === "connect_fail_skip_ok" ||
          env.browserState === "connect_fail_skip_fail"
        ) {
          push(
            "CONNECT_BROWSER",
            { ...s, browserFailedConnect: true },
            staticEvents,
          );
        }
      }

      push(
        "PRIMARY",
        leaveStepLocalReset(
          {
            ...s,
            browserFailedConnect: false,
            completedMask: s.browserConnected
              ? s.completedMask | stepBit("browser")
              : s.completedMask,
          },
          target,
        ),
        staticEvents,
      );
      break;
    }

    case "storage": {
      const target = adjacent(steps, "storage", 1) ?? "plugins";
      const loadingDefaults = isOwner && env.storageRpc === "pending";

      if (!loadingDefaults) {
        if (isOwner && env.storageRpc === "fail_all") {
          push("PRIMARY", { ...s, storageAttemptedError: true }, staticEvents);
        } else if (isOwner && env.storageRpc === "partial_stale_rev") {
          push(
            "PRIMARY",
            {
              ...s,
              storageGitSaved: true,
              storageAttemptedError: true,
            },
            staticEvents,
          );
        } else {
          push(
            "PRIMARY",
            leaveStepLocalReset(
              {
                ...s,
                storageGitSaved: isOwner,
                storageArchiveSaved: isOwner,
                completedMask: s.completedMask | stepBit("storage"),
              },
              target,
            ),
            staticEvents,
          );
        }
      }

      if (loadingDefaults || s.storageAttemptedError) {
        push(
          "SECONDARY",
          leaveStepLocalReset({ ...s, storageAttemptedError: false }, target),
          staticEvents,
        );
      }

      break;
    }

    case "plugins": {
      if (s.automationsEnabled) {
        push(
          "TOGGLE_AUTOMATIONS_OFF",
          { ...s, automationsEnabled: false },
          staticEvents,
        );
      }

      const target = adjacent(steps, "plugins", 1) ?? "skills";
      push(
        "PRIMARY",
        leaveStepLocalReset(
          { ...s, completedMask: s.completedMask | stepBit("plugins") },
          target,
        ),
        staticEvents,
      );
      break;
    }

    case "skills": {
      const target = adjacent(steps, "skills", 1) ?? "analytics";
      push("PRIMARY", leaveStepLocalReset(s, target), staticEvents);
      break;
    }

    case "automations": {
      if (!s.contentFeedQueued) {
        push(
          "QUEUE_CONTENT_FEED",
          { ...s, contentFeedQueued: true },
          staticEvents,
        );
      }

      const target = adjacent(steps, "automations", 1) ?? "analytics";
      push(
        "PRIMARY",
        leaveStepLocalReset(
          {
            ...s,
            completedMask: s.contentFeedQueued
              ? s.completedMask | stepBit("automations")
              : s.completedMask,
          },
          target,
        ),
        staticEvents,
      );
      break;
    }

    case "devices": {
      const target = adjacent(steps, "devices", 1) ?? "analytics";
      push(
        "PRIMARY",
        leaveStepLocalReset(
          { ...s, completedMask: s.completedMask | stepBit("devices") },
          target,
        ),
        staticEvents,
      );
      break;
    }

    case "team-chat": {
      if (!s.teamChatEnabled) {
        push(
          "TOGGLE_TEAM_CHAT_ON",
          {
            ...s,
            teamChatEnabled: true,
            teamChatExplicitlyEnabled: true,
            teamChatProvisionallyEnabled: true,
          },
          staticEvents,
        );
      }

      if (!s.teamChatInviteUrlPresent) {
        push(
          "CREATE_INVITE",
          {
            ...s,
            teamChatEnabled: true,
            teamChatProvisionallyEnabled: s.teamChatEnabled
              ? s.teamChatProvisionallyEnabled
              : true,
            teamChatInviteUrlPresent: true,
          },
          staticEvents,
        );
      }

      if (!s.slackImportQueued) {
        push(
          "IMPORT_SLACK",
          {
            ...s,
            teamChatEnabled: true,
            teamChatProvisionallyEnabled: s.teamChatEnabled
              ? s.teamChatProvisionallyEnabled
              : true,
            slackImportQueued: true,
          },
          staticEvents,
        );
      }

      const target = adjacent(steps, "team-chat", 1) ?? "analytics";

      const isContinue =
        s.slackImportQueued ||
        s.teamChatInviteUrlPresent ||
        s.teamChatExplicitlyEnabled;

      if (isContinue) {
        push(
          "PRIMARY",
          leaveStepLocalReset(
            {
              ...s,
              teamChatProvisionallyEnabled: false,
              completedMask: s.completedMask | stepBit("team-chat"),
            },
            target,
          ),
          staticEvents,
        );
      } else {
        const ev = [...staticEvents];

        if (s.teamChatEnabled && s.teamChatProvisionallyEnabled) {
          ev.push("SILENT_CHOICE_REVERT:team-chat-on-skip");
        }

        push(
          "PRIMARY",
          leaveStepLocalReset(
            {
              ...s,
              teamChatEnabled: s.teamChatProvisionallyEnabled
                ? false
                : s.teamChatEnabled,
              teamChatExplicitlyEnabled: false,
              teamChatInviteUrlPresent: false,
              teamChatProvisionallyEnabled: false,
              slackImportQueued: false,
            },
            target,
          ),
          ev,
        );
      }

      break;
    }

    case "analytics": {
      if (env.analyticsState === "effective_true_fail") {
        push("PRIMARY", { ...s, analyticsSaveError: true }, staticEvents);

        if (s.analyticsSaveError) {
          push("SECONDARY", closeFlow(env, s, false), staticEvents);
        } else {
          push("SECONDARY", { ...s, analyticsSaveError: true }, staticEvents);
        }
      } else {
        push("PRIMARY", closeFlow(env, s, false), staticEvents);
        push("SECONDARY", closeFlow(env, s, false), staticEvents);
      }

      break;
    }
  }

  return out;
}

function baseEnv(
  overrides: Partial<EnvProfile> & { name: string },
): EnvProfile {
  return {
    entry: "first_run",
    platform: "macos",
    role: "owner",
    configState: "ok",
    hostConnected: true,
    pluginsState: "loaded",
    agentSetup: "ready",
    existingServers: 1,
    browserState: "connect_ok",
    storageRpc: "ok",
    analyticsState: "effective_false_ok",
    updateSettingsOnClose: "ok",
    ...overrides,
  };
}

function buildProfiles(): EnvProfile[] {
  return [
    baseEnv({ name: "mac-first-run-happy" }),
    baseEnv({ name: "mac-replay-happy", entry: "replay" }),
    baseEnv({ name: "mac-first-run-no-servers", existingServers: 0 }),
    baseEnv({ name: "linux-first-run-happy", platform: "linux" }),
    baseEnv({ name: "win-first-run-happy", platform: "windows" }),
    baseEnv({ name: "web-first-run-happy", platform: "web" }),
    baseEnv({ name: "member-first-run", role: "member" }),
    baseEnv({ name: "config-error-first-run", configState: "error" }),
    baseEnv({ name: "host-disconnected-first-run", hostConnected: false }),
    baseEnv({ name: "plugins-pending-first-run", pluginsState: "pending" }),
    baseEnv({ name: "plugins-error-first-run", pluginsState: "error" }),
    baseEnv({ name: "agent-unauthed-first-run", agentSetup: "unauthed" }),
    baseEnv({
      name: "agent-pooled-unauthed-first-run",
      agentSetup: "pooled_unauthed",
    }),
    baseEnv({
      name: "browser-already-connected",
      browserState: "already_connected",
    }),
    baseEnv({
      name: "browser-loading-hang-first-run",
      browserState: "loading_hang",
    }),
    baseEnv({
      name: "browser-connect-fail-skip-fail-first-run",
      browserState: "connect_fail_skip_fail",
    }),
    baseEnv({ name: "storage-pending-first-run", storageRpc: "pending" }),
    baseEnv({ name: "storage-fail-all-first-run", storageRpc: "fail_all" }),
    baseEnv({
      name: "storage-partial-stale-rev-first-run",
      storageRpc: "partial_stale_rev",
    }),
    baseEnv({
      name: "analytics-effective-true-fail-first-run",
      analyticsState: "effective_true_fail",
    }),
    baseEnv({
      name: "stress-mac-all-faults",
      agentSetup: "pooled_unauthed",
      browserState: "connect_fail_skip_fail",
      storageRpc: "fail_all",
      analyticsState: "effective_true_fail",
    }),
    baseEnv({
      name: "stress-linux-no-servers-storage-partial",
      platform: "linux",
      existingServers: 0,
      storageRpc: "partial_stale_rev",
    }),
    baseEnv({
      name: "stress-mac-plugins-pending-browser-hang",
      pluginsState: "pending",
      browserState: "loading_hang",
      analyticsState: "effective_true_fail",
    }),
  ];
}

const MAX_STATES_PER_PROFILE = 80_000;

function runBfs(env: EnvProfile, allowReload: boolean) {
  const init = initialState(env);
  const keyToId = new Map<string, number>([[stateKey(env, init), 0]]);
  const states: State[] = [init];
  const revAdj: number[][] = [[]];
  const defectEvents = new Set<string>();
  let truncated = false;
  let forwardTrapStates = 0;

  for (let head = 0; head < states.length; head += 1) {
    const s = states[head];

    if (s === undefined) continue;
    const transitions = getTransitions(env, s, allowReload);

    if (s.screen === "onboarding") {
      const hasAdvancingControl = transitions.some(
        (t) =>
          (t.action === "PRIMARY" ||
            t.action === "SECONDARY" ||
            t.action === "CLOSE_REPLAY" ||
            t.action === "CLICK_STANDALONE_LINK") &&
          (t.next.screen === "app_shell" || t.next.step !== s.step),
      );

      if (!hasAdvancingControl) {
        const hasRetryThenAdvance =
          (s.step === "agent" &&
            transitions.some(
              (t) =>
                t.action === "SECONDARY" ||
                t.action === "PRIMARY" ||
                t.action === "SIGN_IN_AGENT",
            )) ||
          (s.step === "storage" &&
            transitions.some((t) => t.action === "PRIMARY")) ||
          (s.step === "analytics" &&
            transitions.some((t) => t.action === "SECONDARY")) ||
          (s.step === "account" &&
            (s.accountPhase === "signing-in" || s.accountPhase === "linking"));

        if (!hasRetryThenAdvance) {
          forwardTrapStates += 1;
        }
      }
    }

    for (const tr of transitions) {
      for (const ev of tr.events) {
        defectEvents.add(ev);
      }

      const nextKey = stateKey(env, tr.next);
      let nextId = keyToId.get(nextKey);

      if (nextId === undefined) {
        if (states.length >= MAX_STATES_PER_PROFILE) {
          truncated = true;
          continue;
        }

        nextId = states.length;
        keyToId.set(nextKey, nextId);
        states.push(tr.next);
        revAdj.push([]);
      }

      revAdj[nextId]?.push(head);
    }
  }

  const canReachAppShell = new Uint8Array(states.length);
  const revQueue: number[] = [];

  for (let i = 0; i < states.length; i += 1) {
    if (states[i]?.screen === "app_shell") {
      canReachAppShell[i] = 1;
      revQueue.push(i);
    }
  }

  for (let rHead = 0; rHead < revQueue.length; rHead += 1) {
    const cur = revQueue[rHead];

    if (cur === undefined) continue;

    for (const prev of revAdj[cur] ?? []) {
      if (canReachAppShell[prev] === 0) {
        canReachAppShell[prev] = 1;
        revQueue.push(prev);
      }
    }
  }

  let deadlockStates = 0;

  for (let i = 0; i < states.length; i += 1) {
    if (canReachAppShell[i] === 0) {
      deadlockStates += 1;
    }
  }

  return {
    statesVisited: states.length,
    truncated,
    deadlockStates,
    forwardTrapStates,
    defectEvents: [...defectEvents],
  };
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;

  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);

    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

describe("onboarding state-space regression checks", () => {
  it("exercises production provider selection helpers alongside model checks", () => {
    const selected = initialOnboardingProviderSelected({
      id: "claude-code",
      replay: false,
      detected: ["Claude Code"],
      enabled: false,
    });

    expect(selected).toBe(true);
    expect(
      onboardingProviderChanges({
        id: "claude-code",
        enabled: true,
        plugins: [{ id: "provider-claude-code", enabled: false }],
      }),
    ).toEqual([{ pluginId: "provider-claude-code", enabled: true }]);
    expect(
      resolveAgentSetupState({
        health: {
          providerId: "claude-code",
          displayName: "Claude Code",
          status: "unauthenticated",
          statusMessage: null,
          accountEmail: null,
          planLabel: null,
          installedVersion: null,
          canInstall: false,
          canUpdate: false,
          loginCommand: "claude login",
          localLoginCommand: null,
          minimumSupportedVersion: null,
        },
        cliStatus: undefined,
        installing: false,
        installFailure: null,
        signingIn: false,
        signInFailed: false,
        installInfoPending: false,
      }),
    ).toMatchObject({ status: "signIn", canSignIn: true });
  });

  it("has zero deadlocks, zero forward traps, and zero P0/P1 invariant violations across all BFS profiles", () => {
    const profiles = buildProfiles();
    const failures: string[] = [];

    for (const profile of profiles) {
      const result = runBfs(profile, false);

      if (result.truncated) {
        failures.push(`${profile.name}: BFS truncated`);
      }

      if (result.deadlockStates > 0) {
        failures.push(
          `${profile.name}: ${result.deadlockStates} hard deadlock states`,
        );
      }

      if (result.forwardTrapStates > 0) {
        failures.push(
          `${profile.name}: ${result.forwardTrapStates} forward trap states`,
        );
      }

      if (result.defectEvents.length > 0) {
        failures.push(
          `${profile.name}: defects=${result.defectEvents.join(",")}`,
        );
      }
    }

    expect(failures).toEqual([]);
  });

  it("achieves 100% completion with zero invariant violations across seeded HappyPath & Skipper Monte Carlo walks", () => {
    const rng = mulberry32(20261220);
    const profiles = buildProfiles();
    const failures: string[] = [];
    const totalPerPersona = 1_000;

    for (const persona of ["HappyPath", "Skipper"] as const) {
      for (let i = 0; i < totalPerPersona; i += 1) {
        const env = profiles[Math.floor(rng() * profiles.length)];

        if (env === undefined) continue;
        let s = initialState(env);
        let finished = false;

        for (let step = 0; step < 50; step += 1) {
          if (s.screen === "app_shell") {
            finished = true;
            break;
          }

          const transitions = getTransitions(env, s, false);

          if (transitions.length === 0) break;

          const pickFirst = (actions: readonly string[]) => {
            for (const name of actions) {
              const found = transitions.find((t) => t.action === name);

              if (found !== undefined) return found;
            }

            return transitions[0];
          };

          const preferSecondaryAfterError =
            (s.step === "storage" && s.storageAttemptedError) ||
            (s.step === "analytics" && s.analyticsSaveError) ||
            (s.step === "agent" && s.agentSetupApplied && !s.agentAuthed);

          const chosen =
            persona === "HappyPath"
              ? pickFirst(
                  preferSecondaryAfterError
                    ? [
                        "SIGN_IN_AGENT",
                        "SECONDARY",
                        "PRIMARY",
                        "OPEN_OMNYO_ANYWAY",
                      ]
                    : [
                        "GITHUB_SIGNIN_START",
                        "GITHUB_SIGNIN_RESOLVE",
                        "PICK_CONTROLLER_ONLY",
                        "LINK_RESOLVE",
                        "CONNECT_BROWSER",
                        "GRANT_FDA_EXTERNALLY",
                        "SIGN_IN_AGENT",
                        "QUEUE_CONTENT_FEED",
                        "CREATE_INVITE",
                        "PRIMARY",
                        "SECONDARY",
                        "OPEN_OMNYO_ANYWAY",
                      ],
                )
              : pickFirst([
                  "SECONDARY",
                  "CLICK_STANDALONE_LINK",
                  "PRIMARY",
                  "CLOSE_REPLAY",
                  "OPEN_OMNYO_ANYWAY",
                ]);

          if (chosen === undefined) break;

          if (chosen.events.length > 0) {
            failures.push(
              `${persona}#${i}(${env.name}): ${chosen.events.join(",")}`,
            );
            break;
          }

          s = chosen.next;
        }

        if (!finished && s.screen !== "app_shell") {
          failures.push(
            `${persona}#${i}(${env.name}): did not finish (step=${s.step})`,
          );
        }
      }
    }

    expect(failures).toEqual([]);
  });
});
