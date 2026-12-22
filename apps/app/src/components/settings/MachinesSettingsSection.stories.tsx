import type { Host, MachineLifecycle } from "@omnyo/domain";
import type { ProviderCliStatusResponse } from "@omnyo/host-daemon-contract";
import {
  makeHost,
  makeProviderInfo,
} from "@omnyo/test-helpers/domain-fixtures";
import codexLogoUrl from "../../../../../plugins/provider-codex/icons/codex.svg";
import claudeCodeLogoUrl from "../../../../../plugins/provider-claude-code/icons/claude-code.svg";
import { MachineRowContent } from "./MachinesSettingsSection";
import { MachineAccessInlineContent } from "./MachineAccessSettings";
import {
  CONNECT_PAIRED,
  MANUAL_MACHINE_PROVIDER,
  MODAL_MACHINE_PROVIDER,
  machineAccessState,
} from "../../../.ladle/machine-story-fixtures";
import { StoryCard, StoryRow } from "../../../.ladle/story-card";
import { makeProviderCliStatus } from "../../../.ladle/story-fixtures";

export default {
  title: "settings/Machines",
};

const noop = () => {};

const now = Date.parse("2026-09-09T12:00:00Z");

const providerRoster = [
  makeProviderInfo({
    id: "codex",
    displayName: "Codex",
    logoUrl: codexLogoUrl,
  }),
  makeProviderInfo({
    id: "claude-code",
    displayName: "Claude Code",
    logoUrl: claudeCodeLogoUrl,
  }),
];

const SAMPLE_CLI_STATUS = {
  "claude-code": makeProviderCliStatus("claude-code", {
    currentVersion: "2.1.0",
    latestVersion: "2.1.0",
  }),
  codex: makeProviderCliStatus("codex", {
    currentVersion: "0.98.0",
    latestVersion: "0.98.0",
  }),
} satisfies ProviderCliStatusResponse;

const NEEDS_UPDATE_CLI_STATUS = {
  "claude-code": makeProviderCliStatus("claude-code", {
    currentVersion: "2.1.0",
    latestVersion: "2.1.0",
  }),
  codex: makeProviderCliStatus("codex", {
    currentVersion: "0.95.0",
    latestVersion: "0.98.0",
    needsUpdate: true,
    installAction: {
      kind: "update",
      label: "Update",
      command: "codex update",
    },
  }),
} satisfies ProviderCliStatusResponse;

function lifecycle(
  overrides: Partial<MachineLifecycle> = {},
): MachineLifecycle {
  return {
    phase: "active",
    suspendedAt: null,
    message: null,
    pendingLog: "",
    teardown: null,
    ...overrides,
  };
}

function sandbox(overrides: Partial<Host> = {}): Host {
  return makeHost({
    id: "host_sandbox",
    name: "Modal sandbox 3f9a",
    type: "ephemeral",
    machineProviderId: MODAL_MACHINE_PROVIDER.id,
    ...overrides,
  });
}

function Row({
  host,
  machineProvider = MODAL_MACHINE_PROVIDER,
  ...overrides
}: {
  host: Host;
  machineProvider?: typeof MODAL_MACHINE_PROVIDER | null;
} & Partial<Parameters<typeof MachineRowContent>[0]>) {
  return (
    <div className="w-full max-w-2xl rounded-xl border border-border bg-card">
      <MachineRowContent
        host={host}
        isPrimary={false}
        isThisMachine={false}
        platform={null}
        projectCount={0}
        now={now}
        onRename={noop}
        onRemove={noop}
        onReconnect={noop}
        onRetryUpdate={noop}
        onSuspend={noop}
        onResume={noop}
        onRetryCleanup={noop}
        canMoveServerHere={false}
        serverMoveEnabled={false}
        onMoveServerHere={noop}
        lifecycleActionPending={false}
        retryUpdatePending={false}
        machineProvider={machineProvider}
        {...overrides}
      />
    </div>
  );
}

export function Rows() {
  return (
    <StoryCard labelWidth="220px" className="max-w-4xl">
      <StoryRow
        label="online connected machine"
        hint="installed agents, workload counts, and inline permission picker; Move server here lives in the actions menu"
      >
        <Row
          host={makeHost({
            id: "host_build",
            name: "Teammate MacBook Pro",
            machineProviderId: MANUAL_MACHINE_PROVIDER.id,
            maxPermissionMode: "full",
          })}
          machineProvider={MANUAL_MACHINE_PROVIDER}
          platform="darwin"
          projectCount={1}
          providerRoster={providerRoster}
          providerStatus={NEEDS_UPDATE_CLI_STATUS}
          canMoveServerHere
          serverMoveEnabled
        />
      </StoryRow>
      <StoryRow
        label="offline waiting"
        hint="shows chats waiting for this machine and an inline Reconnect action"
      >
        <Row
          host={makeHost({
            id: "host_offline",
            name: "3090",
            machineProviderId: MANUAL_MACHINE_PROVIDER.id,
            status: "disconnected",
            lastSeenAt: now - 6 * 24 * 60 * 60_000,
          })}
          machineProvider={MANUAL_MACHINE_PROVIDER}
          waitingForHostCount={2}
          projectCount={7}
        />
      </StoryRow>
      <StoryRow
        label="provider-made, running"
        hint="a live sandbox labeled by its provider icon and host name"
      >
        <Row
          host={sandbox({ name: "Modal sandbox 0af2" })}
          runningThreadCount={1}
          projectCount={1}
        />
      </StoryRow>
      <StoryRow
        label="pausing"
        hint="the phase replaces the connection word, and the provider's own progress follows it"
      >
        <Row
          host={sandbox({
            name: "Modal sandbox 91c4",
            lifecycle: lifecycle({
              phase: "suspending",
              message: "Saving the sandbox filesystem",
            }),
          })}
        />
      </StoryRow>
      <StoryRow
        label="paused"
        hint="suspended and disconnected; Resume appears inline on the row"
      >
        <Row
          host={sandbox({
            status: "disconnected",
            lastSeenAt: now - 3 * 7 * 24 * 60 * 60_000,
            lifecycle: lifecycle({
              phase: "suspended",
              suspendedAt: now - 3 * 7 * 24 * 60 * 60_000,
            }),
          })}
        />
      </StoryRow>
      <StoryRow
        label="cleanup failed"
        hint="teardown error sits inline under the title with Retry cleanup on the row"
      >
        <Row
          host={sandbox({
            name: "Modal sandbox 55de",
            status: "disconnected",
            lastSeenAt: now - 3 * 7 * 24 * 60 * 60_000,
            lifecycle: lifecycle({
              phase: "removing",
              message: "Provider credentials expired.",
              teardown: { status: "failed", attempt: 3 },
            }),
          })}
        />
      </StoryRow>
    </StoryCard>
  );
}

export function SingleMachine() {
  return (
    <div className="@container/settings max-w-3xl space-y-3">
      <MachineRowContent
        host={makeHost({
          id: "host_pro",
          name: "Mac Pro",
          machineProviderId: null,
        })}
        isPrimary
        isThisMachine
        platform="darwin"
        projectCount={19}
        runningThreadCount={3}
        waitingThreadCount={1}
        providerRoster={providerRoster}
        providerStatus={SAMPLE_CLI_STATUS}
        now={now}
        onRename={noop}
        onRemove={noop}
        onReconnect={noop}
        onRetryUpdate={noop}
        onSuspend={noop}
        onResume={noop}
        onRetryCleanup={noop}
        canMoveServerHere={false}
        serverMoveEnabled
        onMoveServerHere={noop}
        lifecycleActionPending={false}
        retryUpdatePending={false}
        onToggleAvailability={noop}
        machineProvider={null}
        footer={
          <MachineAccessInlineContent
            machineAccess={machineAccessState(CONNECT_PAIRED)}
          />
        }
      />
      <p className="px-1 text-xs text-subtle-foreground">
        Only this machine is connected. Add a Mac or Linux machine to run agents
        on it too.
      </p>
    </div>
  );
}

export function Cluster() {
  return (
    <div className="@container/settings max-w-3xl space-y-3">
      <MachineRowContent
        host={makeHost({
          id: "host_pro",
          name: "Mac Pro",
          machineProviderId: null,
        })}
        isPrimary
        isThisMachine
        isDefaultTarget
        platform="darwin"
        projectCount={19}
        runningThreadCount={3}
        waitingThreadCount={1}
        providerRoster={providerRoster}
        providerStatus={SAMPLE_CLI_STATUS}
        now={now}
        onRename={noop}
        onRemove={noop}
        onReconnect={noop}
        onRetryUpdate={noop}
        onSuspend={noop}
        onResume={noop}
        onRetryCleanup={noop}
        canMoveServerHere={false}
        serverMoveEnabled
        onMoveServerHere={noop}
        lifecycleActionPending={false}
        retryUpdatePending={false}
        onToggleAvailability={noop}
        machineProvider={null}
        footer={
          <MachineAccessInlineContent
            machineAccess={machineAccessState(CONNECT_PAIRED)}
          />
        }
      />
      <div className="space-y-1.5">
        <div className="relative ml-7 flex items-center justify-between text-xs text-subtle-foreground">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-3 -bottom-2 -left-[15px] hidden border-l border-border @min-[36rem]/settings:block"
          />
          <span className="text-[11px]">Connected machines</span>
          <span>New chats start on Mac Pro</span>
        </div>
        <div className="pl-7">
          <div className="divide-y divide-border/60 rounded-xl border border-border bg-card">
            <MachineRowContent
              host={makeHost({
                id: "host_book",
                name: "Teammate MacBook Pro",
                machineProviderId: MANUAL_MACHINE_PROVIDER.id,
              })}
              isPrimary={false}
              isThisMachine={false}
              platform="darwin"
              projectCount={1}
              providerRoster={providerRoster}
              providerStatus={NEEDS_UPDATE_CLI_STATUS}
              now={now}
              onRename={noop}
              onRemove={noop}
              onReconnect={noop}
              onRetryUpdate={noop}
              onSuspend={noop}
              onResume={noop}
              onRetryCleanup={noop}
              canMoveServerHere
              serverMoveEnabled
              onMoveServerHere={noop}
              lifecycleActionPending={false}
              retryUpdatePending={false}
              machineProvider={MANUAL_MACHINE_PROVIDER}
              connectorBranch={{ isOnline: true, isLast: false }}
            />
            <MachineRowContent
              host={makeHost({
                id: "host_gpu",
                name: "3090",
                status: "disconnected",
                lastSeenAt: now - 6 * 24 * 60 * 60_000,
                machineProviderId: MANUAL_MACHINE_PROVIDER.id,
                maxPermissionMode: "auto",
              })}
              isPrimary={false}
              isThisMachine={false}
              platform="linux"
              projectCount={7}
              waitingForHostCount={2}
              now={now}
              onRename={noop}
              onRemove={noop}
              onReconnect={noop}
              onRetryUpdate={noop}
              onSuspend={noop}
              onResume={noop}
              onRetryCleanup={noop}
              canMoveServerHere={false}
              serverMoveEnabled
              onMoveServerHere={noop}
              lifecycleActionPending={false}
              retryUpdatePending={false}
              machineProvider={MANUAL_MACHINE_PROVIDER}
              connectorBranch={{
                isOnline: false,
                isLast: true,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export function NarrowWidth() {
  return (
    <div className="@container/settings max-w-[22rem] space-y-3">
      <MachineRowContent
        host={makeHost({
          id: "host_pro",
          name: "Mac Pro",
          machineProviderId: null,
        })}
        isPrimary
        isThisMachine
        platform="darwin"
        projectCount={19}
        runningThreadCount={2}
        providerRoster={providerRoster}
        providerStatus={SAMPLE_CLI_STATUS}
        now={now}
        onRename={noop}
        onRemove={noop}
        onReconnect={noop}
        onRetryUpdate={noop}
        onSuspend={noop}
        onResume={noop}
        onRetryCleanup={noop}
        canMoveServerHere={false}
        serverMoveEnabled
        onMoveServerHere={noop}
        lifecycleActionPending={false}
        retryUpdatePending={false}
        onToggleAvailability={noop}
        machineProvider={null}
        footer={
          <MachineAccessInlineContent
            machineAccess={machineAccessState(CONNECT_PAIRED)}
          />
        }
      />
      <div className="divide-y divide-border/60 rounded-xl border border-border bg-card">
        <MachineRowContent
          host={makeHost({
            id: "host_gpu",
            name: "3090",
            status: "disconnected",
            lastSeenAt: now - 6 * 24 * 60 * 60_000,
            machineProviderId: MANUAL_MACHINE_PROVIDER.id,
            maxPermissionMode: "auto",
          })}
          isPrimary={false}
          isThisMachine={false}
          platform="linux"
          projectCount={7}
          waitingForHostCount={2}
          now={now}
          onRename={noop}
          onRemove={noop}
          onReconnect={noop}
          onRetryUpdate={noop}
          onSuspend={noop}
          onResume={noop}
          onRetryCleanup={noop}
          canMoveServerHere={false}
          serverMoveEnabled
          onMoveServerHere={noop}
          lifecycleActionPending={false}
          retryUpdatePending={false}
          machineProvider={MANUAL_MACHINE_PROVIDER}
        />
      </div>
    </div>
  );
}
