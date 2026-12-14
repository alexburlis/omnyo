import { useEffect, useState } from "react";
import { spotlightChoices, spotlightVerified } from "@omnyo/domain";
import type { SpotlightVerification } from "@omnyo/desktop-contract";
import { Button } from "@omnyo/shared-ui/button";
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
      check: "idle" | "checking" | SpotlightVerification;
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
  const { data, isFetching, isError, refetch } = useHostMacosSpotlight(hostId, {
    onboarding: true,
  });

  const actions = useMacosSpotlightActions({ hostId });
  const [review, setReview] = useState<Review>({ phase: "intro" });
  const choices = data ? spotlightChoices(data) : [];
  const disabled = data?.indexingState === "disabled";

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

  async function verifyOnce() {
    if (
      review.phase !== "settings" ||
      review.check === "checking" ||
      !actions.verifySpotlight
    )
      return;
    const pending = { ...review, check: "checking" as const };
    setReview(pending);

    const check = await actions
      .verifySpotlight(review.paths)
      .catch(() => "unavailable" as const);

    setReview((current) =>
      current === pending ? { ...pending, check } : current,
    );
  }

  function next() {
    if (done) return onContinue();

    if (review.phase === "intro") {
      setReview({
        phase: "choose",
        choices,
        paths: choices.filter((c) => c.recommended).map((c) => c.path),
      });
    } else if (review.phase === "choose") {
      setReview({ ...review, phase: "settings", check: "idle" });

      if (actions.canOpenSpotlightSettings)
        void actions.openSpotlightSettings(review.paths);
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
        else
          setReview({
            choices: review.choices,
            paths: review.paths,
            phase: "choose",
          });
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
              {actions.canOpenSpotlightSettings &&
              actions.canDragSpotlightFolders ? (
                <Button
                  variant="outline"
                  onClick={() =>
                    void actions.openSpotlightSettings(review.paths)
                  }
                >
                  Show drag helper
                </Button>
              ) : actions.canDragSpotlightFolders ? (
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
                  : review.check === "checking"
                    ? "Checking Search Privacy…"
                    : review.check === "missing"
                      ? "Some folders are missing. Check the list and click Done."
                      : review.check === "cancelled"
                        ? "Check cancelled. You can continue without verifying."
                        : review.check === "unavailable"
                          ? "Couldn’t verify the folders. Check Search Privacy before continuing."
                          : actions.verifySpotlight
                            ? "After clicking Done, you can approve a one-time read of Search Privacy or continue without checking."
                            : "Omnyo can’t read the privacy list. Check the folders in System Settings before continuing."}
              </p>
              {actions.verifySpotlight && !data?.exclusionsReadable && (
                <Button
                  variant="outline"
                  disabled={review.check === "checking"}
                  onClick={() => void verifyOnce()}
                >
                  Verify with administrator approval
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </OnboardingLayout>
  );
}
