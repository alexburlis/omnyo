import { truncateToWidth } from "@omnyo/domain/text-utils";
import { z } from "zod";

const MENU_LABEL_COLUMNS = 40;

export function compactDesktopMenuLabel(
  text: string,
  shortLabel?: string,
): string {
  const name = text.replace(/\s+/gu, " ").trim();

  if (truncateToWidth(name, MENU_LABEL_COLUMNS) === name) return name;

  if (shortLabel !== undefined) return shortLabel;

  return `${truncateToWidth(name, MENU_LABEL_COLUMNS - 1).trimEnd()}…`;
}

const id = z.string().min(1).max(64);

const label = z.string().min(1).max(120);

const heading = z.object({ type: z.literal("label"), id, label }).strict();

const separator = z.object({ type: z.literal("separator"), id }).strict();

const itemFields = {
  type: z.literal("item"),
  id,
  label,
  enabled: z.boolean(),
  checked: z.boolean().optional(),
  checkKind: z.enum(["checkbox", "radio"]).optional(),
};

const leaf = z.discriminatedUnion("type", [
  z
    .object({ ...itemFields, submenu: z.array(z.never()).max(0).optional() })
    .strict(),
  heading,
  separator,
]);

const middle = z.discriminatedUnion("type", [
  z
    .object({ ...itemFields, submenu: z.array(leaf).max(200).optional() })
    .strict(),
  heading,
  separator,
]);

export const omnyoDesktopContextMenuItemSchema = z.discriminatedUnion("type", [
  z
    .object({ ...itemFields, submenu: z.array(middle).max(200).optional() })
    .strict(),
  heading,
  separator,
]);

export type OmnyoDesktopContextMenuItem = z.infer<
  typeof omnyoDesktopContextMenuItemSchema
>;

export const omnyoDesktopContextMenuRequestSchema = z
  .object({
    items: z.array(omnyoDesktopContextMenuItemSchema).min(1).max(200),
    x: z.number().int().nonnegative().max(100_000).optional(),
    y: z.number().int().nonnegative().max(100_000).optional(),
  })
  .strict()
  .superRefine((request, context) => {
    const ids = new Set<string>();
    let count = 0;

    const visit = (items: readonly OmnyoDesktopContextMenuItem[]) => {
      for (const item of items) {
        count += 1;

        if (ids.has(item.id))
          context.addIssue({
            code: "custom",
            message: "Menu item ids must be unique",
          });
        ids.add(item.id);

        if (item.type !== "item") continue;

        if ((item.checked === undefined) !== (item.checkKind === undefined))
          context.addIssue({
            code: "custom",
            message: "Checked menu items require a check kind",
          });

        if (item.submenu) visit(item.submenu);
      }
    };

    visit(request.items);

    if (count > 200)
      context.addIssue({
        code: "custom",
        message: "A menu may contain at most 200 items",
      });
  });

export type OmnyoDesktopContextMenuRequest = z.infer<
  typeof omnyoDesktopContextMenuRequestSchema
>;

export const OMNYO_DESKTOP_SHOW_CONTEXT_MENU_CHANNEL =
  "omnyo-desktop:show-context-menu";
