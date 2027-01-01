import { useEffect, useSyncExternalStore } from "react";
import { defineSplit } from "@/lib/define-split";
import { whenCriticalLoadsSettled } from "@/lib/split-load";
import {
  isToasterRequested,
  markToasterUnavailable,
  subscribeToasterRequest,
} from "./ui/app-toast-runtime";

function ToasterUnavailable({ retry }: { retry: () => void }) {
  useEffect(() => markToasterUnavailable(retry), [retry]);

  return null;
}

const AppToasterSplit = defineSplit<object>({
  id: "app-toaster",
  load: () =>
    import("./AppToasterView").then((module) => module.AppToasterView),
  loading: () => null,
  error: ToasterUnavailable,
});

export function AppToaster() {
  const requested = useSyncExternalStore(
    subscribeToasterRequest,
    isToasterRequested,
  );

  useEffect(() => {
    if (isToasterRequested() || AppToasterSplit.isLoaded()) return;
    let cancelled = false;

    void whenCriticalLoadsSettled().then(() => {
      if (!cancelled && !isToasterRequested() && !AppToasterSplit.isLoaded()) {
        void AppToasterSplit.preloadWhenIdle();
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  return requested ? <AppToasterSplit /> : null;
}
