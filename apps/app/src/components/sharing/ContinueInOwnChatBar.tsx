import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { Environment } from "@omnyo/domain";
import type { ContinueThreadInOwnChatRequest } from "@omnyo/server-contract";
import {
  RouteAnchor,
  useImmediateRouteNavigate,
} from "@/components/ui/app-route-anchor";
import { useHosts } from "@/hooks/queries/host-queries";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { getSettingsRoutePath, getThreadRoutePath } from "@/lib/route-paths";
import { sdk } from "@/lib/sdk";
import { createSubmissionId } from "@/lib/send-outbox/send-outbox-entry";
import { getSharingErrorMessage, useContinueInOwnChat } from "@/lib/sharing";

export interface ContinueInOwnChatBarProps {
  threadId: string;
  threadTitle?: string | null;
  projectId: string;
  sourceEnvironmentId?: string | null;
  defaultProviderId: string;
  effectivePermission: "view" | "comment";
  onReplyWithComment?: () => void;
  className?: string;
}

interface ContinueTargetOption {
  value: string;
  label: string;
  hostId: string;
  connected: boolean;
  environment: ContinueThreadInOwnChatRequest["environment"];
}

const DEFAULT_CONTINUE_TEXT = "Continue from this shared chat.";

function formatEnvironmentLabel(environment: Environment): string {
  const baseName =
    environment.name?.trim() ||
    environment.branchName?.trim() ||
    environment.path?.split("/").filter(Boolean).pop() ||
    environment.id;

  return `Workspace · ${baseName}`;
}

export function ContinueInOwnChatBar({
  threadId,
  threadTitle,
  projectId,
  sourceEnvironmentId,
  defaultProviderId,
  effectivePermission,
  onReplyWithComment,
  className,
}: ContinueInOwnChatBarProps) {
  const navigate = useImmediateRouteNavigate();
  const hostsQuery = useHosts();

  const environmentsQuery = useQuery<Environment[]>({
    queryKey: ["sharing", "continue-environments", projectId],
    queryFn: () =>
      sdk.environments.list({
        projectId,
        status: "ready",
        limit: 25,
      }),
    enabled: projectId.length > 0,
    staleTime: 30_000,
    retry: false,
  });

  const targetOptions = useMemo<ContinueTargetOption[]>(() => {
    const hosts = hostsQuery.data ?? [];

    const sortedHosts = [...hosts].sort((left, right) => {
      const leftConnected = left.status === "connected" ? 0 : 1;
      const rightConnected = right.status === "connected" ? 0 : 1;

      return leftConnected - rightConnected;
    });

    const hostById = new Map(hosts.map((host) => [host.id, host]));

    const environments = (environmentsQuery.data ?? []).filter(
      (environment) => environment.status === "ready",
    );

    const envOptions: ContinueTargetOption[] = environments.map(
      (environment) => {
        const host = hostById.get(environment.hostId);
        const hostName = host?.name;
        const label = formatEnvironmentLabel(environment);

        return {
          value: `reuse:${environment.id}`,
          label: hostName ? `${label} (${hostName})` : label,
          hostId: environment.hostId,
          connected: host ? host.status === "connected" : true,
          environment: {
            type: "reuse",
            environmentId: environment.id,
          },
        };
      },
    );

    const hostOptions: ContinueTargetOption[] = sortedHosts.map((host) => ({
      value: `host:${host.id}`,
      label:
        host.status === "connected"
          ? `${host.name} · Personal workspace`
          : `${host.name} · Personal workspace (offline)`,
      hostId: host.id,
      connected: host.status === "connected",
      environment: {
        type: "host",
        hostId: host.id,
        workspace: { type: "personal" },
      },
    }));

    return [...envOptions, ...hostOptions];
  }, [environmentsQuery.data, hostsQuery.data]);

  const defaultTargetValue = useMemo(() => {
    if (sourceEnvironmentId) {
      const matchingReuse = targetOptions.find(
        (option) => option.value === `reuse:${sourceEnvironmentId}`,
      );

      if (matchingReuse) {
        return matchingReuse.value;
      }
    }

    const firstConnectedHost = targetOptions.find(
      (option) => option.environment.type === "host" && option.connected,
    );

    if (firstConnectedHost) {
      return firstConnectedHost.value;
    }

    return targetOptions[0]?.value ?? "";
  }, [sourceEnvironmentId, targetOptions]);

  const [selectedTargetValue, setSelectedTargetValue] = useState<string>("");

  const [selectedProviderValue, setSelectedProviderValue] =
    useState<string>("");

  const [promptText, setPromptText] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const effectiveTargetValue = targetOptions.some(
    (option) => option.value === selectedTargetValue,
  )
    ? selectedTargetValue
    : defaultTargetValue;

  const selectedTarget =
    targetOptions.find((option) => option.value === effectiveTargetValue) ??
    null;

  const providersQuery = useSystemProviders(
    selectedTarget
      ? {
          hostId: selectedTarget.hostId,
          enabled: true,
        }
      : {
          enabled: false,
        },
  );

  const providers = useMemo(
    () => providersQuery.data ?? [],
    [providersQuery.data],
  );

  const effectiveProviderId = useMemo(() => {
    if (
      selectedProviderValue.length > 0 &&
      (providers.length === 0 ||
        providers.some((provider) => provider.id === selectedProviderValue))
    ) {
      return selectedProviderValue;
    }

    const matchingSource = providers.find(
      (provider) => provider.id === defaultProviderId,
    );

    if (matchingSource) {
      return matchingSource.id;
    }

    return providers[0]?.id ?? defaultProviderId;
  }, [defaultProviderId, providers, selectedProviderValue]);

  const continueMutation = useContinueInOwnChat({ threadId });

  const isTargetsLoading = hostsQuery.isLoading || environmentsQuery.isLoading;

  const handleSubmit = async () => {
    if (!selectedTarget || continueMutation.isPending) {
      return;
    }

    setErrorMessage(null);
    const trimmed = promptText.trim();

    try {
      const created = await continueMutation.mutateAsync({
        submissionId: createSubmissionId(),
        environment: selectedTarget.environment,
        providerId: effectiveProviderId,
        input: [
          {
            type: "text",
            text: trimmed.length > 0 ? trimmed : DEFAULT_CONTINUE_TEXT,
          },
        ],
        ...(threadTitle?.trim() ? { title: threadTitle.trim() } : {}),
      });

      navigate(
        getThreadRoutePath({
          projectId: created.projectId,
          threadId: created.id,
        }),
      );
    } catch (error) {
      setErrorMessage(getSharingErrorMessage(error));
    }
  };

  return (
    <div
      data-continue-in-own-chat=""
      className={cn("mx-auto w-full max-w-3xl px-2 pb-2", className)}
    >
      <div className="flex flex-col gap-1.5 rounded-xl border border-border-seam bg-card px-3 py-2 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs leading-5">
          <div className="flex min-w-0 items-start gap-2 text-muted-foreground">
            <Icon
              name="Lock"
              className="mt-[3px] size-3.5 shrink-0 text-subtle-foreground"
              aria-hidden="true"
            />
            <span>
              {effectivePermission === "comment"
                ? "Comment-only access — reply in comments or continue in your own chat."
                : "View-only access — continue in your own chat to run prompts."}
            </span>
          </div>

          {effectivePermission === "comment" && onReplyWithComment ? (
            <Button
              type="button"
              variant="soft"
              size="xs"
              onClick={onReplyWithComment}
              className="ml-auto shrink-0"
            >
              <Icon name="MessageSquare" aria-hidden="true" />
              <span>Reply with comment</span>
            </Button>
          ) : null}
        </div>

        {errorMessage ? (
          <p
            role="alert"
            className="flex min-w-0 items-start gap-2 text-xs leading-5 text-destructive-text"
          >
            <Icon
              name="AlertCircle"
              className="mt-[3px] size-3.5 shrink-0"
              aria-hidden="true"
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {errorMessage}
            </span>
          </p>
        ) : null}

        {targetOptions.length === 0 && !isTargetsLoading ? (
          <p className="text-xs leading-5 text-muted-foreground">
            Connect a machine in{" "}
            <RouteAnchor
              href={getSettingsRoutePath("machines")}
              className="text-foreground underline underline-offset-2 hover:text-primary"
            >
              Settings
            </RouteAnchor>{" "}
            to continue this conversation in your own chat.
          </p>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmit();
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <Input
              aria-label="Follow-up prompt for your own chat"
              placeholder="Optional instruction to start your own chat..."
              value={promptText}
              disabled={continueMutation.isPending}
              onChange={(event) => setPromptText(event.target.value)}
              className="h-8 min-w-48 flex-1 text-xs"
            />

            <Select
              value={effectiveTargetValue}
              disabled={
                continueMutation.isPending || targetOptions.length === 0
              }
              onValueChange={setSelectedTargetValue}
            >
              <SelectTrigger
                aria-label="Machine or environment"
                className="h-8 w-52 shrink-0 text-xs"
              >
                <Icon
                  name="Laptop"
                  className="mr-1.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <SelectValue
                  placeholder={
                    isTargetsLoading ? "Loading machines..." : "Select machine"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {targetOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {providers.length > 1 ? (
              <Select
                value={effectiveProviderId}
                disabled={continueMutation.isPending}
                onValueChange={setSelectedProviderValue}
              >
                <SelectTrigger
                  aria-label="Agent provider"
                  className="h-8 w-32 shrink-0 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((provider) => (
                    <SelectItem key={provider.id} value={provider.id}>
                      {provider.displayName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}

            <Button
              type="submit"
              size="sm"
              disabled={!selectedTarget || continueMutation.isPending}
              className="h-8 shrink-0 px-3 text-xs"
            >
              <span>
                {continueMutation.isPending
                  ? "Continuing..."
                  : "Continue in my own chat"}
              </span>
              <Icon name="ArrowRight" className="size-3.5" aria-hidden="true" />
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
