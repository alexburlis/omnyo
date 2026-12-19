import type { OnboardingProgress } from "@omnyo/domain";

export const ONBOARDING_PROGRESS_STORAGE_KEY = "omnyo.onboarding.progress.v1";

export const ONBOARDING_SEEN_STORAGE_KEY = "omnyo.onboarding.seen";

export function readLocalOnboardingProgress(): OnboardingProgress | null {
  try {
    const raw = window.localStorage.getItem(ONBOARDING_PROGRESS_STORAGE_KEY);

    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("step" in parsed) ||
      typeof parsed.step !== "string" ||
      parsed.step.length === 0 ||
      !("startedAt" in parsed) ||
      typeof parsed.startedAt !== "string"
    ) {
      return null;
    }

    const completedSteps =
      "completedSteps" in parsed && Array.isArray(parsed.completedSteps)
        ? parsed.completedSteps.filter(
            (item): item is string =>
              typeof item === "string" && item.length > 0,
          )
        : [];

    return {
      step: parsed.step,
      completedSteps,
      startedAt: parsed.startedAt,
    };
  } catch {
    return null;
  }
}

export function writeLocalOnboardingProgress(
  progress: OnboardingProgress,
): void {
  try {
    window.localStorage.setItem(
      ONBOARDING_PROGRESS_STORAGE_KEY,
      JSON.stringify(progress),
    );
  } catch {
    return;
  }
}

export function clearLocalOnboardingProgress(): void {
  try {
    window.localStorage.removeItem(ONBOARDING_PROGRESS_STORAGE_KEY);
  } catch {
    return;
  }
}

export function readOnboardingSeen(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_SEEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberOnboardingSeen(): void {
  try {
    window.localStorage.setItem(ONBOARDING_SEEN_STORAGE_KEY, "1");
  } catch {
    return;
  }
}

export function clearOnboardingSeen(): void {
  try {
    window.localStorage.removeItem(ONBOARDING_SEEN_STORAGE_KEY);
  } catch {
    return;
  }
}
