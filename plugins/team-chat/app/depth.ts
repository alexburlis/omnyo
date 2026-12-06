import type { CSSProperties } from "react";

/** Inner shadow that makes a recessed fill read as cut into the surface. */
export const WELL_INSET_CLASS = "inset-shadow-[0_1px_2px_var(--shadow-color)]";

/** The same cut for inline chips, which are too short for the full shadow. */
export const WELL_INSET_SUBTLE_CLASS =
  "inset-shadow-[0_0.5px_1px_var(--shadow-color)]";

/**
 * Fades the timeline into the canvas above a bottom-docked composer. Goes on
 * the composer's wrapper and is as tall as the timeline's bottom padding, so
 * the newest message is untouched when the timeline rests at the bottom.
 */
export const COMPOSER_DOCK_FADE_CLASS =
  "relative before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-3 before:bg-gradient-to-t before:from-background before:to-transparent";

const AVATAR_HUES = [25, 65, 110, 155, 200, 245, 290, 335];

const AVATAR_TINTS: CSSProperties[] = AVATAR_HUES.map((hue) => ({
  backgroundColor: `color-mix(in oklch, oklch(0.72 0.14 ${hue}) 32%, var(--background))`,
  color: `color-mix(in oklch, oklch(0.62 0.15 ${hue}) 50%, var(--foreground))`,
  borderColor: `color-mix(in oklch, oklch(0.7 0.13 ${hue}) 26%, transparent)`,
}));

/**
 * Initials-avatar colours for one person: the same quiet hue wherever they
 * appear. Mixed against the theme's canvas and ink, so it follows light and
 * dark without a second palette.
 */
export function avatarTintStyle(userId: string): CSSProperties {
  let hash = 0;

  for (const char of userId) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  }

  return AVATAR_TINTS[hash % AVATAR_TINTS.length] ?? {};
}
