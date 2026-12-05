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
