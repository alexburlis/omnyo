import { useEffect, useState } from "react";
import {
  groupSpotlightChoices,
  spotlightChoices,
  spotlightVerified,
} from "@omnyo/domain";
import type { SpotlightVerification } from "@omnyo/desktop-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import { Icon } from "@omnyo/shared-ui/icon";
import { MacosSpotlightDragTile } from "@/components/settings/MacosSpotlightSection";
import {
  useHostMacosSpotlight,
  useMacosSpotlightActions,
} from "@/hooks/queries/macos-spotlight-queries";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";

type ReviewState =
  | { phase: "choose" }
  | {
      phase: "settings";
      paths: string[];
      check: "idle" | "checking" | SpotlightVerification;
    };

export function OnboardingSpotlightStep({
  chrome,
  hostId,
  onBack,
  onContinue,
  onSkip,
}: {
  chrome: OnboardingStepChrome;
  hostId: string | null;
  onBack: () => void;
  onContinue: () => void;
  onSkip: () => void;
}) {
  const { data, isFetching, isError, refetch } = useHostMacosSpotlight(hostId, {
    onboarding: true,
  });

  const actions = useMacosSpotlightActions({ hostId });
  const [review, setReview] = useState<ReviewState>({ phase: "choose" });
  const [selectedPaths, setSelectedPaths] = useState<string[] | null>(null);

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {},
  );

  const choices = data ? spotlightChoices(data) : [];
  const groups = groupSpotlightChoices(choices);
  const disabled = data?.indexingState === "disabled";

  const activePaths = (
    selectedPaths ??
    choices.filter((choice) => choice.recommended).map((choice) => choice.path)
  ).filter((path) => choices.some((choice) => choice.path === path));

  const selectedSet = new Set(activePaths);

  const settingsPaths =
    review.phase === "settings" ? review.paths : activePaths;

  const verified =
    review.phase === "settings" &&
    (data?.exclusionsReadable && !isError
      ? spotlightVerified(data, review.paths)
      : review.check === "verified");

  const watch =
    review.phase === "settings" &&
    review.check !== "checking" &&
    !verified &&
    !disabled;

  useEffect(() => {
    if (!watch) return;
    const refresh = () => void refetch({ cancelRefetch: false });
    const timer = setInterval(refresh, 3000);
    const stop = setTimeout(() => clearInterval(timer), 120000);
    window.addEventListener("focus", refresh);

    return () => {
      clearInterval(timer);
      clearTimeout(stop);
      window.removeEventListener("focus", refresh);
    };
  }, [watch, refetch]);

  const { dismissHelper } = actions;
  useEffect(() => {
    if (review.phase !== "settings" || verified) return;

    const dismiss = () => dismissHelper?.();
    window.addEventListener("focus", dismiss);

    return () => {
      window.removeEventListener("focus", dismiss);
      dismiss();
    };
  }, [review.phase, verified, dismissHelper]);

  const emptyMessage = disabled
    ? "Spotlight indexing is off. You can leave it off."
    : !hostId
      ? "Connect this Mac to configure Spotlight exclusions."
      : !data || isError
        ? isFetching
          ? "Checking folders on this Mac…"
          : "Couldn’t check folders. Try again in Settings → Machines."
        : !choices.length
          ? "No folders need Spotlight exclusions on this Mac."
          : null;

  const done =
    review.phase === "settings" || (emptyMessage !== null && !isFetching);

  async function verifyOnce() {
    if (
      review.phase !== "settings" ||
      review.check === "checking" ||
      !actions.verifySpotlight
    )
      return;
    const pending = { ...review, check: "checking" as const };
    setReview(pending);

    const nextCheck = await actions
      .verifySpotlight(review.paths)
      .catch(() => "unavailable" as const);

    setReview((current) =>
      current === pending ? { ...pending, check: nextCheck } : current,
    );
  }

  function next() {
    if (done) return onContinue();

    if (emptyMessage !== null || activePaths.length === 0) return;

    setReview({
      phase: "settings",
      paths: activePaths,
      check: "idle",
    });

    if (actions.canOpenSpotlightSettings) {
      void actions.openSpotlightSettings(activePaths);
    }
  }

  const count = activePaths.length;

  return (
    <OnboardingLayout
      {...chrome}
      step="spotlight"
      title="Keep Spotlight fast"
      description="Exclude busy Omnyo and cache folders from Spotlight search."
      primaryLabel={
        done
          ? "Continue"
          : emptyMessage !== null
            ? "Continue"
            : actions.canOpenSpotlightSettings
              ? `Exclude ${count} ${count === 1 ? "folder" : "folders"}`
              : "Show instructions"
      }
      primaryDisabled={
        review.phase === "choose" && emptyMessage === null
          ? count === 0
          : !done && emptyMessage !== null
      }
      onPrimary={next}
      secondaryLabel={done ? undefined : "Skip"}
      onSecondary={done ? undefined : onSkip}
      onBack={() => {
        if (review.phase === "settings") {
          setSelectedPaths(review.paths);
          setReview({ phase: "choose" });
        } else {
          onBack();
        }
      }}
      footerNote="Change anytime in System Settings → Spotlight."
    >
      {review.phase === "choose" ? (
        emptyMessage !== null ? (
          <p className="text-sm text-muted-foreground" role="status">
            {emptyMessage}
          </p>
        ) : (
          <div className="space-y-2">
            {groups.map((group) => {
              const groupPaths = group.folders.map((folder) => folder.path);

              const checkedCount = groupPaths.filter((path) =>
                selectedSet.has(path),
              ).length;

              const allSelected =
                groupPaths.length > 0 && checkedCount === groupPaths.length;

              const someSelected = checkedCount > 0 && !allSelected;
              const expanded = Boolean(expandedGroups[group.id]);

              return (
                <div
                  key={group.id}
                  className="overflow-hidden rounded-lg border border-border bg-card/40"
                >
                  <div className="flex items-center gap-3 px-3 py-2.5">
                    <Checkbox
                      aria-label={group.title}
                      checked={
                        allSelected
                          ? true
                          : someSelected
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={() => {
                        setSelectedPaths(
                          allSelected
                            ? activePaths.filter(
                                (path) => !groupPaths.includes(path),
                              )
                            : [...new Set([...activePaths, ...groupPaths])],
                        );
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium">
                          {group.title}
                        </span>
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                          {group.folders.length}{" "}
                          {group.folders.length === 1 ? "folder" : "folders"}
                        </span>
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {group.subtitle}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-label={
                        expanded
                          ? `Hide ${group.title} folders`
                          : `Show ${group.title} folders`
                      }
                      onClick={() =>
                        setExpandedGroups((prev) => ({
                          ...prev,
                          [group.id]: !expanded,
                        }))
                      }
                      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    >
                      <Icon
                        name={expanded ? "ChevronDown" : "ChevronRight"}
                        aria-hidden
                        className="size-4"
                      />
                    </button>
                  </div>
                  {expanded && (
                    <div className="space-y-1.5 border-t border-border/70 px-3 py-2 pl-9">
                      {group.folders.map((folder) => (
                        <label
                          key={folder.path}
                          className="flex items-center gap-2.5 text-xs"
                        >
                          <Checkbox
                            checked={selectedSet.has(folder.path)}
                            onCheckedChange={(checked) =>
                              setSelectedPaths(
                                checked === true
                                  ? [...new Set([...activePaths, folder.path])]
                                  : activePaths.filter(
                                      (path) => path !== folder.path,
                                    ),
                              )
                            }
                          />
                          <span
                            className="min-w-0 break-all font-mono text-muted-foreground"
                            title={folder.path}
                          >
                            {folder.label}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="space-y-3 text-sm">
          {verified ? (
            <p role="status">Spotlight now excludes your selected folders.</p>
          ) : (
            <>
              {actions.actionState.status === "failed" && (
                <p role="alert">Open Spotlight in System Settings to finish.</p>
              )}
              {actions.canOpenSpotlightSettings &&
              actions.canDragSpotlightFolders ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    onClick={() =>
                      void actions.openSpotlightSettings(settingsPaths)
                    }
                  >
                    Show drag tile
                  </Button>
                  {actions.verifySpotlight && !data?.exclusionsReadable && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={review.check === "checking"}
                      onClick={() => void verifyOnce()}
                    >
                      Check list
                    </Button>
                  )}
                </div>
              ) : actions.canDragSpotlightFolders ? (
                <>
                  <MacosSpotlightDragTile
                    folderPaths={settingsPaths}
                    onStartDrag={actions.startSpotlightFoldersDrag}
                  />
                  {actions.verifySpotlight && !data?.exclusionsReadable && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={review.check === "checking"}
                      onClick={() => void verifyOnce()}
                    >
                      Check list
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <p>
                    Drop these folders into Search Privacy, then click Done.
                  </p>
                  <ul className="break-all font-mono text-xs text-muted-foreground">
                    {settingsPaths.map((path) => (
                      <li key={path}>{path}</li>
                    ))}
                  </ul>
                  {actions.verifySpotlight && !data?.exclusionsReadable && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={review.check === "checking"}
                      onClick={() => void verifyOnce()}
                    >
                      Check list
                    </Button>
                  )}
                </>
              )}
              <p role="status" className="text-xs text-muted-foreground">
                {data?.exclusionsReadable && !isError
                  ? "Drop the tile into Search Privacy, then click Done. Checking automatically…"
                  : review.check === "checking"
                    ? "Checking Search Privacy…"
                    : review.check === "missing"
                      ? "Some folders are missing. Drop them in Search Privacy and try again."
                      : review.check === "cancelled"
                        ? "Check cancelled. Continue when ready."
                        : review.check === "unavailable"
                          ? "Couldn’t verify the folders. Check Search Privacy before continuing."
                          : actions.verifySpotlight
                            ? "Drop the tile into Search Privacy, then click Done."
                            : "Omnyo can’t read the privacy list. Check Search Privacy before continuing."}
              </p>
            </>
          )}
        </div>
      )}
    </OnboardingLayout>
  );
}
