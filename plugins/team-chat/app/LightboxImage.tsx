import { useLayoutEffect, useRef, useState } from "react";
import type { AttachmentSummary } from "../contract-shared";
import { teamChatImageThumbUrl } from "./image-urls";

export function LightboxImage({
  attachment,
}: {
  attachment: AttachmentSummary;
}) {
  const thumbUrl = teamChatImageThumbUrl(
    attachment.downloadUrl,
    attachment.mime,
    640,
  );

  const imageRef = useRef<HTMLImageElement>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = imageRef.current;

    if (el?.complete && el.naturalWidth > 0) {
      setLoadedUrl(attachment.downloadUrl);
    }
  }, [attachment.downloadUrl]);

  const showPlaceholder =
    thumbUrl !== attachment.downloadUrl &&
    loadedUrl !== attachment.downloadUrl;

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="relative flex max-h-[75dvh] max-w-full items-center justify-center">
        {showPlaceholder ? (
          <img
            aria-hidden="true"
            src={thumbUrl}
            alt=""
            className="pointer-events-none absolute max-h-[75dvh] max-w-full rounded object-contain"
          />
        ) : null}
        <img
          ref={imageRef}
          src={attachment.downloadUrl}
          alt={attachment.fileName}
          decoding="async"
          onLoad={() => setLoadedUrl(attachment.downloadUrl)}
          onError={() => setLoadedUrl(attachment.downloadUrl)}
          className={`max-h-[75dvh] max-w-full rounded object-contain ${
            showPlaceholder ? "opacity-0" : ""
          }`}
        />
      </div>
      <a
        href={attachment.downloadUrl}
        download={attachment.fileName}
        className="text-xs font-medium text-muted-foreground underline hover:text-foreground"
      >
        Download {attachment.fileName}
      </a>
    </div>
  );
}
