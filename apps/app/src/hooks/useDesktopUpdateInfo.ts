import { useEffect, useState } from "react";
import type {
  OmnyoDesktopApi,
  OmnyoDesktopInfo,
} from "@omnyo/desktop-contract";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";

interface DesktopUpdateInfo {
  desktopApi: OmnyoDesktopApi | null;
  desktopInfo: OmnyoDesktopInfo | null;
  isDesktop: boolean;
}

const cachedDesktopInfoByApi = new WeakMap<OmnyoDesktopApi, OmnyoDesktopInfo>();

export function useDesktopUpdateInfo(): DesktopUpdateInfo {
  const [desktopApi] = useState<OmnyoDesktopApi | null>(() =>
    getOmnyoDesktopInfo(),
  );

  const [desktopInfo, setDesktopInfo] = useState<OmnyoDesktopInfo | null>(() =>
    desktopApi === null
      ? null
      : (cachedDesktopInfoByApi.get(desktopApi) ?? null),
  );

  useEffect(() => {
    const api = desktopApi;

    if (api === null) {
      return;
    }

    let awaitingSnapshot = true;
    void api
      .getInfo()
      .then((info) => {
        if (!awaitingSnapshot) return;
        cachedDesktopInfoByApi.set(api, info);
        setDesktopInfo(info);
      })
      .catch(() => undefined);

    const unsubscribe = api.onChange((info) => {
      awaitingSnapshot = false;
      cachedDesktopInfoByApi.set(api, info);
      setDesktopInfo(info);
    });

    return () => {
      awaitingSnapshot = false;
      unsubscribe();
    };
  }, [desktopApi]);

  return { desktopApi, desktopInfo, isDesktop: desktopApi !== null };
}
