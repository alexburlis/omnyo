import { useEffect, useState } from "react";
import {
  getAccountSessionStore,
  getPreferencesStorage,
  getProfileStore,
} from "@/lib/native";
import { getActiveProfileConnector } from "./connector";
import { resetLocalState, resetOnLaunch } from "./e2e";
import { revealApp } from "./LaunchSplash";

export interface AppBootState {
  ready: boolean;
}

const eagerBootPromise: Promise<void> | null = resetOnLaunch
  ? null
  : (async () => {
      getPreferencesStorage();

      const [loaded] = await Promise.all([
        getProfileStore().load(),
        getAccountSessionStore().load(),
      ]);

      const active =
        loaded.profiles.find((p) => p.id === loaded.activeProfileId) ?? null;

      if (active) getActiveProfileConnector().activate(active);
    })();

export function useAppBoot(): AppBootState {
  const [state, setState] = useState<AppBootState>({ ready: false });
  const [failure, setFailure] = useState<Error | null>(null);
  useEffect(() => {
    let cancelled = false;

    const boot =
      eagerBootPromise ??
      (async () => {
        await Promise.all([
          getProfileStore().load(),
          getAccountSessionStore().load(),
        ]);
        getPreferencesStorage();

        if (resetOnLaunch) await resetLocalState();
      })();

    boot
      .then(() => {
        if (!cancelled) setState({ ready: true });
      })
      .catch(() => {
        if (!cancelled) {
          revealApp();
          setFailure(
            new Error(
              "Saved mobile data could not be loaded. Restart the app to try again.",
            ),
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (failure !== null) throw failure;

  return state;
}
