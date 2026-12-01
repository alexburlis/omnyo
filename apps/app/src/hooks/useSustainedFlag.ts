import { useEffect, useState } from "react";

export const SHORT_LIVED_STATUS_DELAY_MS = 1_500;

interface SustainedFlagState {
  episode: number;
  previousFlag: boolean;
  sustainedEpisode: number | null;
}

export function useSustainedFlag(flag: boolean, delayMs: number): boolean {
  const [state, setState] = useState<SustainedFlagState>({
    episode: 0,
    previousFlag: flag,
    sustainedEpisode: null,
  });

  const episode =
    flag !== state.previousFlag && flag ? state.episode + 1 : state.episode;

  if (flag !== state.previousFlag) {
    setState((prev) => ({
      ...prev,
      episode: flag ? prev.episode + 1 : prev.episode,
      previousFlag: flag,
    }));
  }

  useEffect(() => {
    if (!flag) {
      return;
    }

    const timeout = window.setTimeout(
      () =>
        setState((prev) => ({
          ...prev,
          sustainedEpisode: prev.episode,
        })),
      delayMs,
    );

    return () => window.clearTimeout(timeout);
  }, [delayMs, episode, flag]);

  return flag && state.sustainedEpisode === episode;
}
