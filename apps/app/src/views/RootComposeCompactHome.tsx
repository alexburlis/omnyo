import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { OverflowFade } from "@/components/ui/overflow-fade";
import { COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY } from "@/components/promptbox/ComposerEditorSlot";

const COMPACT_HOME_CHROME_OFFSET_PX = 56;

const COMPACT_HOME_COLUMN_CLASS =
  "mx-auto w-full max-w-[760px] px-4 max-md:px-3";

interface RootComposeCompactHomeProps {
  children: ReactNode;
  composer: ReactNode;
  aboveComposer?: ReactNode;
}

function useCompactHomeMetrics(hasAboveComposer: boolean) {
  const regionRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const scrollContentRef = useRef<HTMLDivElement>(null);
  const bottomSpacerRef = useRef<HTMLDivElement>(null);
  const composerFadeRef = useRef<HTMLDivElement>(null);
  const pinnedToBottomRef = useRef(true);
  const adjustingScrollRef = useRef(false);

  useLayoutEffect(() => {
    const region = regionRef.current;
    const composer = composerRef.current;
    const scrollViewport = scrollViewportRef.current;
    const scrollContent = scrollContentRef.current;
    const bottomSpacer = bottomSpacerRef.current;
    const composerFade = composerFadeRef.current;

    if (
      !region ||
      !composer ||
      !scrollViewport ||
      !scrollContent ||
      !bottomSpacer ||
      !composerFade
    ) {
      return;
    }

    if (hasAboveComposer) {
      pinnedToBottomRef.current = true;
    }

    const handleScroll = () => {
      if (adjustingScrollRef.current) return;

      pinnedToBottomRef.current =
        scrollViewport.scrollHeight -
          scrollViewport.clientHeight -
          scrollViewport.scrollTop <=
        2;
    };

    const measure = () => {
      const editor = composer.querySelector<HTMLElement>(
        "[data-promptbox-editor-scroll]",
      );

      if (editor) {
        const editorChromeHeight = composer.offsetHeight - editor.offsetHeight;
        composer.style.setProperty(
          COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY,
          `${region.offsetHeight - COMPACT_HOME_CHROME_OFFSET_PX - editorChromeHeight}px`,
        );
      }

      bottomSpacer.style.height = `${composer.offsetHeight}px`;

      if (hasAboveComposer && pinnedToBottomRef.current) {
        adjustingScrollRef.current = true;
        scrollViewport.scrollTop = Math.max(
          0,
          scrollViewport.scrollHeight - scrollViewport.clientHeight,
        );
        adjustingScrollRef.current = false;
      }

      composerFade.hidden =
        scrollViewport.scrollHeight <= scrollViewport.clientHeight;
    };

    measure();

    if (hasAboveComposer) {
      scrollViewport.addEventListener("scroll", handleScroll, {
        passive: true,
      });
    }

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);

    observer?.observe(region);
    observer?.observe(composer);
    observer?.observe(scrollContent);

    return () => {
      if (hasAboveComposer) {
        scrollViewport.removeEventListener("scroll", handleScroll);
      }

      observer?.disconnect();
    };
  }, [hasAboveComposer]);

  return {
    regionRef,
    composerRef,
    scrollViewportRef,
    scrollContentRef,
    bottomSpacerRef,
    composerFadeRef,
  };
}

export function RootComposeCompactHome({
  children,
  composer,
  aboveComposer,
}: RootComposeCompactHomeProps) {
  const {
    regionRef,
    composerRef,
    scrollViewportRef,
    scrollContentRef,
    bottomSpacerRef,
    composerFadeRef,
  } = useCompactHomeMetrics(Boolean(aboveComposer));

  return (
    <div
      ref={regionRef}
      data-testid="root-compose-compact-home"
      className="relative min-h-0 flex-1"
    >
      <div
        ref={scrollViewportRef}
        data-testid="root-compose-compact-scroll-viewport"
        data-page-scroll-viewport=""
        className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain"
      >
        <div
          ref={scrollContentRef}
          data-testid="root-compose-compact-scroll-content"
          className="flex min-h-full flex-col"
          style={{ paddingTop: COMPACT_HOME_CHROME_OFFSET_PX }}
        >
          <div className="flex flex-1 flex-col">
            <div className={cn(COMPACT_HOME_COLUMN_CLASS, "my-auto py-4")}>
              {children}
            </div>
          </div>
          {aboveComposer ? (
            <div
              data-testid="root-compose-compact-above-composer"
              className={cn(COMPACT_HOME_COLUMN_CLASS, "shrink-0 pb-3.5")}
            >
              {aboveComposer}
            </div>
          ) : null}
          <div
            ref={bottomSpacerRef}
            aria-hidden
            data-testid="root-compose-compact-bottom-spacer"
          />
        </div>
      </div>
      <div
        aria-hidden="true"
        className="omnyo-compact-home-top-fade pointer-events-none absolute inset-x-0 top-0 z-10 h-20"
      />
      <div
        ref={composerRef}
        data-testid="root-compose-compact-composer"
        data-compact-composer-dock-host=""
        className="absolute inset-x-0 bottom-0 z-10"
      >
        <div ref={composerFadeRef} data-testid="root-compose-compact-fade">
          <OverflowFade placement="above" tone="background" size="lg" />
        </div>
        <div className="omnyo-compact-composer-dock pb-[max(0.75rem,var(--omnyo-compact-composer-pb,0.5rem))]">
          <div className={COMPACT_HOME_COLUMN_CLASS}>{composer}</div>
        </div>
      </div>
    </div>
  );
}
