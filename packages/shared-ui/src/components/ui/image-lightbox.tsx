import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
} from "react";
import { ZoomableImage } from "./zoomable-image";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Button } from "./button";
import { usePersistentOverlayFocus } from "./responsive-overlay";
import { usePortalScopeProps } from "../../lib/portal-scope";
import { useBrowserDimmingModal } from "../../hooks/useBrowserDimmingModal";
import { Icon } from "./icon";

type ImageLightboxKeyAction = "close" | "next" | "previous";

const IMAGE_TRANSPARENCY_CHECKER_BASE =
  "color-mix(in oklch, var(--ink) 5%, var(--canvas))";

const IMAGE_TRANSPARENCY_CHECKER_MARK =
  "color-mix(in oklch, var(--ink) 14%, var(--canvas))";

export const IMAGE_TRANSPARENCY_CHECKER_STYLE: CSSProperties = {
  backgroundColor: IMAGE_TRANSPARENCY_CHECKER_BASE,
  backgroundImage: `conic-gradient(${IMAGE_TRANSPARENCY_CHECKER_MARK} 25%, ${IMAGE_TRANSPARENCY_CHECKER_BASE} 0 50%, ${IMAGE_TRANSPARENCY_CHECKER_MARK} 0 75%, ${IMAGE_TRANSPARENCY_CHECKER_BASE} 0)`,
  backgroundSize: "16px 16px",
};

interface ImageLightboxKeyActionInput {
  event: Pick<
    KeyboardEvent,
    "altKey" | "ctrlKey" | "defaultPrevented" | "key" | "metaKey"
  >;
  hasNavigation: boolean;
}

interface WrappedImageIndexInput {
  currentIndex: number;
  direction: "next" | "previous";
  itemCount: number;
}

interface ImageLightboxProps {
  hasMultipleImages?: boolean;
  previousDisabled?: boolean;
  nextDisabled?: boolean;
  navigationStatus?: string;
  imageAlt: string;
  imageSrc: string | null;
  fullResolutionSrc?: string | null;
  placeholderSrc?: string | null;
  isOpen?: boolean;
  onClose: () => void;
  onNext?: () => void;
  onPrevious?: () => void;
  title: string;
}

export function getImageLightboxKeyAction({
  event,
  hasNavigation,
}: ImageLightboxKeyActionInput): ImageLightboxKeyAction | null {
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  ) {
    return null;
  }

  if (event.key === "Escape") {
    return "close";
  }

  if (!hasNavigation) {
    return null;
  }

  if (event.key === "ArrowLeft") {
    return "previous";
  }

  if (event.key === "ArrowRight") {
    return "next";
  }

  return null;
}

export function getWrappedImageIndex({
  currentIndex,
  direction,
  itemCount,
}: WrappedImageIndexInput): number {
  if (itemCount <= 0) {
    return currentIndex;
  }

  if (direction === "previous") {
    return currentIndex === 0 ? itemCount - 1 : currentIndex - 1;
  }

  return currentIndex === itemCount - 1 ? 0 : currentIndex + 1;
}

export function ImageLightbox({
  hasMultipleImages = false,
  previousDisabled = false,
  nextDisabled = false,
  navigationStatus,
  imageAlt,
  imageSrc,
  fullResolutionSrc,
  placeholderSrc,
  isOpen,
  onClose,
  onNext,
  onPrevious,
  title,
}: ImageLightboxProps) {
  const isVisible = isOpen ?? imageSrc !== null;
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  const requestClose = useCallback(() => closeRef.current(), []);
  const scopeProps = usePortalScopeProps();
  useBrowserDimmingModal(isVisible);
  usePersistentOverlayFocus({
    open: isVisible,
    panelRef,
    requestClose,
  });

  const hasNavigation =
    hasMultipleImages && onPrevious !== undefined && onNext !== undefined;

  useEffect(() => {
    if (!isVisible) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const action = getImageLightboxKeyAction({
        event,
        hasNavigation,
      });

      if (!action) {
        return;
      }

      switch (action) {
        case "close":
          event.preventDefault();
          onClose();

          return;
        case "previous":
          if (!onPrevious || previousDisabled) {
            return;
          }

          event.preventDefault();
          onPrevious();

          return;
        case "next":
          if (!onNext || nextDisabled) {
            return;
          }

          event.preventDefault();
          onNext();

          return;
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    hasNavigation,
    isVisible,
    onClose,
    onNext,
    onPrevious,
    nextDisabled,
    previousDisabled,
  ]);

  if (!isVisible) return null;

  return (
    <DialogPrimitive.Root
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) {
          requestClose();
        }
      }}
    >
      <DialogPrimitive.Portal container={document.body}>
        <DialogPrimitive.Content
          asChild
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            panelRef.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <div
            ref={panelRef}
            {...scopeProps}
            data-media-viewer=""
            onPointerDown={(event) => event.stopPropagation()}
            onFocus={(event) => event.stopPropagation()}
            data-no-secondary-panel-swipe=""
            data-no-sidebar-swipe=""
            aria-modal="true"
            tabIndex={-1}
            className="fixed inset-0 z-[100] flex h-dvh w-full cursor-zoom-out overflow-hidden items-center justify-center bg-black/95 outline-none"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                onClose();
              }
            }}
          >
            <DialogPrimitive.Title className="sr-only">
              {title}
            </DialogPrimitive.Title>
            {imageSrc ? (
              <ZoomableImage
                key={imageSrc}
                checkerStyle={IMAGE_TRANSPARENCY_CHECKER_STYLE}
                fullResolutionSrc={fullResolutionSrc}
                placeholderSrc={placeholderSrc}
                src={imageSrc}
                alt={imageAlt}
                onClose={onClose}
              />
            ) : (
              <div
                role="status"
                aria-label="Loading image"
                className="flex size-32 flex-col items-center justify-center gap-2 rounded-xl bg-black/35 text-sm text-white/60 sm:size-48"
              >
                <Icon
                  name="Loading"
                  aria-hidden="true"
                  className="size-5 animate-spin"
                />
                <span>Loading image…</span>
              </div>
            )}

            {hasNavigation ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute left-[max(0.5rem,env(safe-area-inset-left))] top-1/2 size-11 -translate-y-1/2 rounded-full bg-black/45 text-white hover:bg-black/60 hover:text-white disabled:pointer-events-auto"
                  onClick={onPrevious}
                  disabled={previousDisabled}
                  aria-label="Previous image"
                >
                  <Icon
                    name="ChevronLeft"
                    aria-hidden="true"
                    className="size-5"
                  />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-[max(0.5rem,env(safe-area-inset-right))] top-1/2 size-11 -translate-y-1/2 rounded-full bg-black/45 text-white hover:bg-black/60 hover:text-white disabled:pointer-events-auto"
                  onClick={onNext}
                  disabled={nextDisabled}
                  aria-label="Next image"
                >
                  <Icon
                    name="ChevronRight"
                    aria-hidden="true"
                    className="size-5"
                  />
                </Button>
              </>
            ) : null}

            {navigationStatus ? (
              <p
                role="status"
                className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] max-w-full px-4 text-center text-sm text-white"
              >
                {navigationStatus}
              </p>
            ) : null}

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="absolute right-[max(0.5rem,env(safe-area-inset-right))] top-[max(0.5rem,env(safe-area-inset-top))] size-11 rounded-full bg-black/45 text-white hover:bg-black/60 hover:text-white"
              onClick={onClose}
              aria-label="Close image preview"
            >
              <Icon name="X" aria-hidden="true" className="size-5" />
            </Button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
