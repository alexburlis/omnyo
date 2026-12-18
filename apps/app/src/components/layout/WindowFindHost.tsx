import { useCallback, useEffect } from "react";
import { observeNativeViewOcclusion } from "../secondary-panel/useIsBrowserViewOccluded";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import {
  getOmnyoDesktopInfo,
  readWindowFindTopOffset,
} from "@/lib/omnyo-desktop";

export function WindowFindHost() {
  const openWindowFind = useCallback((): boolean => {
    const desktop = getOmnyoDesktopInfo();

    if (desktop?.openWindowFind === undefined) {
      return false;
    }

    desktop.openWindowFind({ topOffset: readWindowFindTopOffset() });

    return true;
  }, []);

  useAppCommandHandler("window.find", openWindowFind);

  useEffect(() => {
    const desktop = getOmnyoDesktopInfo();

    if (!desktop?.onWindowFindBoundsChange || !desktop.setWindowFindOccluded)
      return;
    let stop: (() => void) | undefined;

    const unsubscribe = desktop.onWindowFindBoundsChange((bounds) => {
      stop?.();
      stop = bounds
        ? observeNativeViewOcclusion(
            () => DOMRect.fromRect(bounds),
            (value) => desktop.setWindowFindOccluded?.(value),
          )
        : undefined;
    });

    return () => {
      unsubscribe();
      stop?.();
      desktop.setWindowFindOccluded?.(false);
    };
  }, []);

  return null;
}
