import { z } from "zod";
import { omnyoDesktopBrowserViewBoundsSchema } from "./browser.js";

export const OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ITEMS = 8;

export const OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS = 4;

export const OMNYO_DESKTOP_TOAST_OVERLAY_MAX_TITLE_LENGTH = 512;

export const OMNYO_DESKTOP_TOAST_OVERLAY_MAX_DESCRIPTION_LENGTH = 2048;

export const OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH = 128;

export const OMNYO_DESKTOP_TOAST_OVERLAY_MAX_KEY_LENGTH = 128;

export const omnyoDesktopToastOverlayToneSchema = z.enum([
  "default",
  "message",
  "success",
  "warning",
  "error",
  "loading",
]);

export type OmnyoDesktopToastOverlayTone = z.infer<
  typeof omnyoDesktopToastOverlayToneSchema
>;

export const omnyoDesktopToastOverlayActionSchema = z
  .object({
    index: z
      .number()
      .int()
      .min(0)
      .max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS - 1),
    label: z.string().min(1).max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH),
    emphasis: z.enum(["soft", "ghost", "card"]),
  })
  .strict();

export type OmnyoDesktopToastOverlayAction = z.infer<
  typeof omnyoDesktopToastOverlayActionSchema
>;

export const omnyoDesktopToastOverlayItemSchema = z
  .object({
    key: z.string().min(1).max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_KEY_LENGTH),
    variant: z.enum(["app", "sonner"]),
    tone: omnyoDesktopToastOverlayToneSchema,
    title: z.string().max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_TITLE_LENGTH),
    description: z
      .string()
      .max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_DESCRIPTION_LENGTH)
      .nullable(),
    descriptionLink: z
      .object({
        index: z
          .number()
          .int()
          .min(0)
          .max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS - 1),
        badge: z.string().max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH),
        accessibleSuffix: z
          .string()
          .max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_LABEL_LENGTH),
      })
      .strict()
      .optional(),
    actions: z
      .array(omnyoDesktopToastOverlayActionSchema)
      .max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS),
    dismissible: z.boolean(),
    hasCloseButton: z.boolean(),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
    opacity: z.number().min(0).max(1),
  })
  .strict();

export type OmnyoDesktopToastOverlayItem = z.infer<
  typeof omnyoDesktopToastOverlayItemSchema
>;

export const omnyoDesktopToastOverlayStateSchema = z
  .object({
    measure: z.literal(true).optional(),
    bounds: omnyoDesktopBrowserViewBoundsSchema,
    items: z
      .array(omnyoDesktopToastOverlayItemSchema)
      .max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ITEMS),
  })
  .strict();

export type OmnyoDesktopToastOverlayState = z.infer<
  typeof omnyoDesktopToastOverlayStateSchema
>;

export const omnyoDesktopToastOverlayEventSchema = z.discriminatedUnion(
  "type",
  [
    z
      .object({
        type: z.literal("size"),
        key: z.string().min(1).max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_KEY_LENGTH),
        width: z.number().finite().positive(),
        height: z.number().finite().positive(),
      })
      .strict(),
    z
      .object({
        type: z.literal("action"),
        key: z.string().min(1).max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_KEY_LENGTH),
        actionIndex: z
          .number()
          .int()
          .min(0)
          .max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_ACTIONS - 1),
      })
      .strict(),
    z
      .object({
        type: z.literal("close"),
        key: z.string().min(1).max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_KEY_LENGTH),
      })
      .strict(),
    z
      .object({
        type: z.literal("dismiss"),
        key: z.string().min(1).max(OMNYO_DESKTOP_TOAST_OVERLAY_MAX_KEY_LENGTH),
      })
      .strict(),
    z
      .object({
        type: z.literal("hover"),
        hovered: z.boolean(),
      })
      .strict(),
  ],
);

export type OmnyoDesktopToastOverlayEvent = z.infer<
  typeof omnyoDesktopToastOverlayEventSchema
>;
