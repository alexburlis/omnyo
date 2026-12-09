import { z } from "zod";
import { appCommandIdSchema } from "@omnyo/domain";

const item = z
  .object({
    enabled: z.boolean(),
    title: z.string().min(1).max(120).optional(),
    checked: z.boolean().optional(),
  })
  .strict();

const edit = z
  .object({
    target: z.enum(["app", "text"]),
    title: z.string().min(1).max(60),
    enabled: z.boolean(),
  })
  .strict();

export const omnyoDesktopMenuStateSchema = z
  .object({
    commands: z.partialRecord(appCommandIdSchema, item),
    undo: edit,
    redo: edit,
  })
  .strict();

export type OmnyoDesktopMenuState = z.infer<typeof omnyoDesktopMenuStateSchema>;

export const OMNYO_DESKTOP_SET_MENU_STATE_CHANNEL =
  "omnyo-desktop:set-menu-state";

/**
 * The server, interface and update status a window runs, for the Help menu.
 * Its own channel: desktop builds that predate it ignore the message, while an
 * extra key in the strict menu state would make them drop every update.
 */
export const omnyoDesktopVersionSummarySchema = z
  .object({
    headline: z.string().min(1).max(80),
    rows: z
      .array(
        z
          .object({
            label: z.string().min(1).max(30),
            value: z.string().min(1).max(80),
          })
          .strict(),
      )
      .max(4),
  })
  .strict();

export type OmnyoDesktopVersionSummary = z.infer<
  typeof omnyoDesktopVersionSummarySchema
>;

export const OMNYO_DESKTOP_SET_VERSION_SUMMARY_CHANNEL =
  "omnyo-desktop:set-version-summary";
