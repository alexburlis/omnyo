import { Icon } from "@omnyo/shared-ui/icon";
import { Button } from "@omnyo/shared-ui/button";
import { useProviderCliInstallRunner } from "@/components/provider-cli/provider-cli-install";
import {
  PROVIDER_CLI_INSTALL_PHASE_LABELS,
  providerCliJobKey,
} from "@/components/provider-cli/provider-cli-install-store";
import type { ModelFavoriteChipItem } from "./model-favorites";
import type { PickerCliInstall } from "./useModelPickerCatalogs";

export function matchesCliSearch(
  {
    provider,
    status,
  }: {
    provider: string;
    status: { displayName: string; executableName: string };
  },
  search: string,
  favorites: readonly ModelFavoriteChipItem[],
): boolean {
  const query = search.trim().toLowerCase();

  return (
    !query ||
    [status.displayName, provider, status.executableName].some((name) =>
      name.toLowerCase().includes(query),
    ) ||
    favorites.some(
      (item) =>
        item.favorite.providerId === provider &&
        item.description.modelLabel.toLowerCase().includes(query),
    )
  );
}

function installProgress(
  key: string,
  runner: ReturnType<typeof useProviderCliInstallRunner>,
  checking: boolean,
): string | null {
  if (runner.runningJobKey === key) {
    const phase = runner.runningPhase;

    return phase === null || phase === "installing"
      ? "Installing"
      : PROVIDER_CLI_INSTALL_PHASE_LABELS[phase];
  }

  if (runner.queuedJobKeys.has(key)) return "Queued";

  return checking ? "Checking" : null;
}

export function ModelPickerCliInstall({
  install,
}: {
  install: PickerCliInstall;
}) {
  const runner = useProviderCliInstallRunner();
  const { hostId, hostName, issue, checking } = install;
  const { displayName } = issue.status;
  const key = providerCliJobKey(hostId, issue.provider);

  const retry =
    runner.failuresByJobKey.get(key)?.issueFingerprint === issue.fingerprint;

  const progress = installProgress(key, runner, checking);

  const action = retry
    ? `Retry ${displayName} install`
    : `Install ${displayName}`;

  const label = progress === null ? action : `${displayName} · ${progress}…`;
  const title = `${label} on ${hostName}`;

  return (
    <div role="row" className="col-span-full">
      <div
        role="gridcell"
        className="flex min-w-0 items-center gap-2 px-2 py-1 text-xs"
      >
        <Button
          type="button"
          size="xs"
          variant="secondary"
          aria-label={title}
          disabled={progress !== null}
          className="min-w-0 max-md:pointer-coarse:h-9"
          onClick={() => runner.startInstall({ hostId, hostName, issue })}
        >
          {progress === null ? (
            <Icon name="Download" aria-hidden />
          ) : (
            <Icon name="Spinner" className="animate-spin" aria-hidden />
          )}
          <span className="truncate" aria-live="polite">
            {label}
          </span>
        </Button>
        <span className="min-w-0 truncate text-subtle-foreground">
          on {hostName}
        </span>
      </div>
    </div>
  );
}
