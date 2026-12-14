import { useEffect, useState } from "react";
import { spotlightChoices, spotlightVerified } from "@omnyo/domain";
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import { MacosSpotlightDragTile } from "@/components/settings/MacosSpotlightSection";
import {
  useHostMacosSpotlight,
  useMacosSpotlightActions,
} from "@/hooks/queries/macos-spotlight-queries";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";

type Review =
  | { phase: "intro" }
  | {
      phase: "choose";
      choices: ReturnType<typeof spotlightChoices>;
      paths: string[];
    }
  | {
      phase: "settings";
      choices: ReturnType<typeof spotlightChoices>;
      paths: string[];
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
  const { data, isFetching, isError, refetch } = useHostMacosSpotlight(hostId);
  const actions = useMacosSpotlightActions({ hostId });
  const [review, setReview] = useState<Review>({ phase: "intro" });
  const choices = data ? spotlightChoices(data) : [];
  const disabled = data?.indexingState === "disabled";

  const verified =
    review.phase === "settings" &&
    !!data &&
    !isError &&
    spotlightVerified(data, review.paths);

  const watch =
    review.phase === "settings" &&
    data?.exclusionsReadable &&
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

  const message = disabled
    ? "Spotlight indexing is off. You can leave it off."
    : !hostId
      ? "Connect this Mac to review folders in Settings → Machines."
      : !data || isError
        ? isFetching
          ? "Checking folders on this Mac…"
          : "Couldn’t check folders. Try again in Settings → Machines."
        : !choices.length
          ? "No more folders to review on this Mac."
          : null;

  const done =
    review.phase === "settings" ||
    (review.phase === "intro" && message !== null && !isFetching);

  function next() {
    if (done) return onContinue();

    if (review.phase === "intro") {
      setReview({
        phase: "choose",
        choices,
        paths: choices.filter((c) => c.recommended).map((c) => c.path),
      });
    } else if (review.phase === "choose") {
      setReview({ ...review, phase: "settings" });

      if (actions.canOpenSpotlightSettings)
        void actions.openSpotlightSettings();
    }
  }

  return (
    <OnboardingLayout
      {...chrome}
      step="spotlight"
      title="Reduce Spotlight indexing"
      description="Omnyo writes logs, databases and caches as you work. Exclude busy folders to reduce indexing. Their contents won’t appear in Spotlight."
      primaryLabel={
        done
          ? "Continue"
          : review.phase === "intro"
            ? "Review folders"
            : actions.canOpenSpotlightSettings
              ? "Open System Settings"
              : "Show instructions"
      }
      primaryDisabled={
        review.phase === "choose"
          ? !review.paths.length
          : review.phase === "intro" && !done && !!message
      }
      onPrimary={next}
      secondaryLabel={done ? undefined : "Skip for now"}
      onSecondary={done ? undefined : onSkip}
      onBack={() => {
        if (review.phase === "intro") onBack();
        else if (review.phase === "choose") setReview({ phase: "intro" });
        else setReview({ ...review, phase: "choose" });
      }}
      footerNote="Optional. You can change exclusions in System Settings → Spotlight → Search Privacy."
    >
      {review.phase === "intro" ? (
        <p className="text-sm text-muted-foreground" role="status">
          {message ??
            "Only Omnyo folders are preselected. Excluding one also hides any worktrees inside it."}
        </p>
      ) : review.phase === "choose" ? (
        <div className="space-y-3">
          <p className="text-sm">Choose folders to exclude on this Mac.</p>
          <div className="max-h-60 overflow-y-auto rounded-lg border border-border">
            {review.choices.map(({ path, label, recommended }) => (
              <label
                key={path}
                className="flex items-center gap-3 px-3 py-2 text-sm"
              >
                <Checkbox
                  checked={review.paths.includes(path)}
                  onCheckedChange={(checked) =>
                    setReview({
                      ...review,
                      paths:
                        checked === true
                          ? [...review.paths, path]
                          : review.paths.filter((p) => p !== path),
                    })
                  }
                />
                <span className="min-w-0 break-all" title={path}>
                  {label}
                </span>
                {recommended && (
                  <span className="ml-auto text-xs text-muted-foreground">
                    Recommended
                  </span>
                )}
              </label>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          {verified ? (
            <p role="status">Spotlight excludes all selected folders.</p>
          ) : (
            <>
              {actions.actionState.status === "failed" && (
                <p role="alert">Open Spotlight in System Settings to finish.</p>
              )}
              {actions.canDragSpotlightFolders ? (
                <MacosSpotlightDragTile
                  folderPaths={review.paths}
                  onStartDrag={actions.startSpotlightFoldersDrag}
                />
              ) : (
                <>
                  <p>Add these folders in Search Privacy, then click Done.</p>
                  <ul className="break-all">
                    {review.paths.map((path) => (
                      <li key={path}>{path}</li>
                    ))}
                  </ul>
                </>
              )}
              <p role="status" className="text-muted-foreground">
                {data?.exclusionsReadable && !isError
                  ? "Click Done in Search Privacy. Omnyo checks when you return."
                  : "Omnyo can’t read the privacy list. Check the folders in System Settings before continuing."}
              </p>
            </>
          )}
        </div>
      )}
    </OnboardingLayout>
  );
}
