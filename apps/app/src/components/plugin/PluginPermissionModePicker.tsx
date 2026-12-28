import { useCallback, useEffect, useMemo } from "react";
import type { ExperimentalPermissionModePickerProps } from "@omnyo/plugin-sdk";
import { PermissionModePicker } from "@/components/pickers/PermissionModePicker";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import { useThreadCreationOptions } from "@/hooks/useThreadCreationOptions";
import { sdk } from "@/lib/sdk";
import { resolvePluginExecutionRouting } from "./plugin-execution-routing";

export function PluginPermissionModePicker({
  providerId,
  value,
  onChange,
  routing,
  align = "end",
  disabled,
  className,
}: ExperimentalPermissionModePickerProps) {
  const resolvedRouting = useMemo(
    () => resolvePluginExecutionRouting(routing),
    [routing],
  );

  const routedEnvironmentId =
    routing?.kind === "environment" ? routing.environmentId : undefined;

  const canLookupEnvironment =
    routedEnvironmentId !== undefined && sdk.environments?.get !== undefined;

  const routedEnvironment = useEnvironment(routedEnvironmentId, {
    enabled: canLookupEnvironment,
  });

  const resolveClaudeProfileHostId = useCallback(
    () => routedEnvironment.data?.hostId ?? null,
    [routedEnvironment.data?.hostId],
  );

  const controlledKey = `${resolvedRouting.key}\0${providerId}\0${value}`;

  const controller = useThreadCreationOptions({
    scope: "component-local",
    initialProviderId: providerId,
    initialPermissionMode: value,
    automaticClaudeProfile: true,
    environmentHostId: routedEnvironment.data?.hostId,
    claudeProjectId: routedEnvironment.data?.projectId,
    resolveClaudeProfileHostId: canLookupEnvironment
      ? resolveClaudeProfileHostId
      : undefined,
    resetKey: controlledKey,
    resolveProviderRouting: () => resolvedRouting.query,
  });

  const providerMatches =
    providerId.length > 0 && controller.selectedProviderId === providerId;

  useEffect(() => {
    if (
      providerMatches &&
      controller.permissionModeIsVerified &&
      controller.permissionMode !== value
    ) {
      onChange(controller.permissionMode);
    }
  }, [
    controller.permissionMode,
    controller.permissionModeIsVerified,
    onChange,
    providerMatches,
    value,
  ]);

  if (!providerMatches) return null;

  return (
    <PermissionModePicker
      value={controller.permissionMode}
      options={controller.permissionModeOptions}
      onChange={onChange}
      supported={controller.permissionModeOptions.length > 0}
      showWhenSingleOption
      align={align}
      disabled={disabled || !controller.permissionModeIsVerified}
      className={className}
    />
  );
}
