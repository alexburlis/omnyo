import { useEffect, useSyncExternalStore } from "react";
import type { EarlyLiveImage } from "./early-live-read";

export function useEarlyLiveThumbnail(
  threadId: string | undefined,
  src: string | undefined,
  srcSet?: string,
  sizes?: string,
): EarlyLiveImage | null {
  const image = useSyncExternalStore(
    (listener) => {
      window.addEventListener("omnyo-early-live-images", listener);

      return () =>
        window.removeEventListener("omnyo-early-live-images", listener);
    },
    () =>
      window.__omnyoEarlyLiveImages?.read(threadId, src, srcSet, sizes) ?? null,
    () => null,
  );

  useEffect(
    () => (image ? window.__omnyoEarlyLiveImages?.retain(image) : undefined),
    [image],
  );

  return image;
}
