import { useEffect, useState } from "react";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";

export function useDesktopIsFullScreen(): boolean {
  const [isFullScreen, setIsFullScreen] = useState(false);
  useEffect(() => {
    const api = getOmnyoDesktopInfo();
    let cancelled = false;

    const unsubscribe = api?.onWindowStateChange?.((state) =>
      setIsFullScreen(state.isFullScreen),
    );

    void api?.getWindowState?.().then((state) => {
      if (!cancelled) setIsFullScreen(state.isFullScreen);
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  return isFullScreen;
}
