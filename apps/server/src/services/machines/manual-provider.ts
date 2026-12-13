import { validatePluginMachineProviderDeclaration } from "@omnyo/plugin-sdk/internal/host-policy";
import type { MachineEnrollments } from "./enrollments.js";
import type { MachineEnrollmentService } from "./machine-services.js";
import type { HostEnrollmentCommandResponse } from "@omnyo/server-contract";
import {
  manualEnrollmentCommand,
  manualEnrollmentPowerShellCommand,
  shortEnrollmentCommand,
  shortEnrollmentUrl,
  shortEnrollmentPowerShellCommand,
} from "./manual-enrollment-command.js";
import {
  invokePluginInline,
  type PluginMachineProviderBridge,
  type PluginMachineProviderRecord,
} from "../plugins/plugin-extension-bridge.js";

const MANUAL_PROVIDER_OWNER = "core";

export function createManualMachineProviderRecord(
  enrollments: MachineEnrollments,
): PluginMachineProviderRecord {
  return {
    pluginId: MANUAL_PROVIDER_OWNER,
    provider: validatePluginMachineProviderDeclaration({
      id: "manual",
      displayName: "Manual machine setup",
      description:
        "Run one command on a machine you already have to connect it to this server.",
      icon: "Terminal",
      async create(context) {
        context.signal.throwIfAborted();
        const resource = { key: context.key };
        await context.checkpoint(resource);
        context.report.step("Preparing machine enrollment");
        let hostName: string;

        try {
          const enrollment = await enrollments.prepare({
            key: context.key,
            signal: context.signal,
          });

          context.report.step("Run the enrollment command shown below");
          ({ hostName } = await enrollments.waitForConnection({
            enrollmentId: enrollment.id,
            timeoutMs: 15 * 60_000,
            signal: context.signal,
          }));
        } catch (error) {
          enrollments.clearPending(context.key);
          throw error;
        }

        context.report.step("Machine connected");

        return {
          status: "created",
          name: hostName,
          resource,
        };
      },
      async reconcileCleanup() {
        return { status: "removed" };
      },
      async remove(context) {
        context.report.step(
          `Uninstall the machine service with its original installer: install-machine.sh --uninstall --host-id ${context.hostId} (on Windows: & '<path-to-node.exe>' "$env:USERPROFILE\\.omnyo-machines\\<server>\\install-machine-windows.mjs" --uninstall --host-id ${context.hostId}, using the Node.js executable from setup or its private copy under $env:LOCALAPPDATA\\Omnyo)`,
        );

        return { status: "removed" };
      },
    }),
  };
}

export function withManualMachineProvider(
  bridge: PluginMachineProviderBridge,
  enrollments: MachineEnrollmentService,
): PluginMachineProviderBridge {
  const manual = createManualMachineProviderRecord(
    enrollments.forOwner(MANUAL_PROVIDER_OWNER),
  );

  return {
    decisionTimeoutMs: bridge.decisionTimeoutMs,
    listMachineProviders: () => [
      manual,
      ...bridge
        .listMachineProviders()
        .filter((record) => record.provider.id !== manual.provider.id),
    ],
    getMachineProvider: (id) =>
      id === manual.provider.id ? manual : bridge.getMachineProvider(id),
    async invokeProvider(record, label, run) {
      if (record.pluginId !== MANUAL_PROVIDER_OWNER)
        return bridge.invokeProvider(record, label, run);

      return invokePluginInline(run);
    },
  };
}

export async function manualHostCommand(
  enrollments: MachineEnrollmentService,
  hostId: string,
): Promise<HostEnrollmentCommandResponse> {
  const bootstrap = await enrollments.pendingBootstrapForHost({
    hostId,
    owner: MANUAL_PROVIDER_OWNER,
  });

  if (bootstrap === null) return null;
  const shortCode = enrollments.shortCodeForBootstrap(bootstrap);

  return {
    command: manualEnrollmentCommand(bootstrap),
    windowsCommand: manualEnrollmentPowerShellCommand(bootstrap),
    windowsSignInCommand: manualEnrollmentPowerShellCommand(
      bootstrap,
      "sign-in",
    ),
    expiresAt: bootstrap.expiresAt,
    ...(shortCode === null
      ? {}
      : {
          shortCommand: {
            code: shortCode.code,
            command: shortEnrollmentCommand(
              bootstrap.serverUrl,
              shortCode.code,
            ),
            windowsCommand: shortEnrollmentPowerShellCommand(
              bootstrap.serverUrl,
              shortCode.code,
            ),
            windowsSignInCommand: shortEnrollmentPowerShellCommand(
              bootstrap.serverUrl,
              shortCode.code,
              "sign-in",
            ),
            pageUrl: shortEnrollmentUrl(
              bootstrap.serverUrl,
              shortCode.code,
              "posix",
            ),
            expiresAt: shortCode.expiresAt,
          },
        }),
  };
}
