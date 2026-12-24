import type { ReactNode } from "react";
import { ComposerBannerBand } from "../ComposerBannerStack";
import { ComposerUpperChrome } from "./ComposerUpperChrome";

export { ComposerBannerBand as ComposerCrownBand };

export interface ComposerAboveDockProps {
  scrollToBottom: ReactNode;
  isPrimaryComposer: boolean;
  showsPrompt: boolean;
  hasDockSurface: boolean;
  hasMobileActionRow: boolean;
  upperChrome: ReactNode;
  crown: ReactNode;
  anchorContent: ReactNode;
}

export function ComposerAboveDock({
  scrollToBottom,
  isPrimaryComposer,
  showsPrompt,
  hasDockSurface,
  hasMobileActionRow,
  upperChrome,
  crown,
  anchorContent,
}: ComposerAboveDockProps) {
  return (
    <div>
      {scrollToBottom}
      <div
        data-app-composer=""
        data-app-composer-role={isPrimaryComposer ? "primary" : "secondary"}
        data-promptbox-shell=""
        data-has-prompt={showsPrompt}
        data-has-dock-surface={hasDockSurface}
        data-composer-host-work-errors={
          showsPrompt && hasDockSurface ? "" : undefined
        }
        className="relative flex flex-col [--composer-gap:0.5rem]"
      >
        <ComposerUpperChrome>{upperChrome}</ComposerUpperChrome>
        <div
          data-follow-up-composer-anchor=""
          data-composer-prompt-visible={showsPrompt ? "" : undefined}
          data-composer-mobile-action={hasMobileActionRow ? "" : undefined}
        >
          <ComposerBannerBand>{crown}</ComposerBannerBand>
          {anchorContent}
        </div>
      </div>
    </div>
  );
}
