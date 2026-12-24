import { expect, it } from "vitest";
import * as menu from "@omnyo/shared-ui/menu-styles";
import { buttonVariants } from "@omnyo/shared-ui/button";
import { COARSE_POINTER_INPUT_HEIGHT_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { cn } from "@omnyo/shared-ui/lib/utils";

it("uses native menu pitch, padding, separators, captions and accent highlights", () => {
  expect(menu.MENU_CONTENT_BASE_CLASS.split(" ")).toContain("p-1.25");
  expect(menu.MENU_CONTENT_BASE_CLASS.split(" ")).toContain(
    "omnyo-glass-popover",
  );
  expect(menu.MENU_CONTENT_SIZE_CLASSES).toEqual({
    auto: "",
    compact: "min-w-40",
    default: "min-w-44",
    wide: "min-w-52",
    picker: "w-60",
  });
  expect(menu.MENU_CONTENT_SCROLLABLE_CLASS).toContain("overflow-y-auto");
  expect(menu.MENU_LABEL_TRUNCATE_CLASS).toContain("truncate");
  expect(menu.MENU_HINT_LABEL_CLASS).toContain("text-muted-foreground");
  expect(menu.truncateMenuLabel("  Hello   world  ")).toBe("Hello world");
  expect(menu.truncateMenuLabel("a".repeat(120), 10)).toBe(`${"a".repeat(9)}…`);

  for (const classes of [
    menu.MENU_ITEM_BASE_CLASS,
    menu.MENU_SUB_TRIGGER_BASE_CLASS,
    menu.MENU_CHECKBOX_ITEM_BASE_CLASS,
    menu.MENU_RADIO_ITEM_BASE_CLASS,
  ]) {
    expect(classes).toContain("py-1");
    expect(classes).toContain("text-sm");
    expect(classes).toContain("leading-4");
    expect(classes).not.toContain("py-[0.3125rem]");
  }

  expect(menu.MENU_SEPARATOR_BASE_CLASS).toBe(
    "mx-2 my-1.25 h-(--hairline) bg-border-hairline",
  );
  expect(menu.MENU_LABEL_BASE_CLASS).toContain(
    "text-caption leading-[14px] font-semibold",
  );
  expect(menu.MENU_ITEM_NEUTRAL_STATE_CLASS).toContain(
    "focus:bg-(--system-accent)",
  );
  expect(menu.MENU_ITEM_DESTRUCTIVE_STATE_CLASS).toContain(
    "focus:text-destructive-foreground",
  );
  expect("MENU_INDICATOR_SLOT_CLASS" in menu).toBe(true);
});

it("constrains long labels at every menu level while respecting narrower callers", () => {
  for (const kind of ["context", "dropdown", "menubar"] as const) {
    for (const submenu of [true, false]) {
      const classes = menu.menuContentClass(kind, { submenu }).split(" ");
      expect(classes).toContain(menu.MENU_WIDTH_CLASS);
      expect(classes).toContain("overflow-y-auto");
      expect(classes).toContain("[overflow-wrap:anywhere]");
      expect(classes.filter((c) => c.startsWith("z-"))).toEqual([
        kind === "context" ? "z-[70]" : "z-50",
      ]);
    }
  }

  expect(
    menu.menuContentClass("context", { className: "max-w-64" }),
  ).not.toContain(menu.MENU_WIDTH_CLASS);
  expect(menu.MENU_COMPACT_CONTENT_CLASS).toContain("[overflow-wrap:anywhere]");
});

it("uses the native fine-pointer ladder while retaining coarse-pointer heights", () => {
  for (const [size, fine, coarse] of [
    ["default", "h-7", "pointer-coarse:h-9"],
    ["xs", "h-5", "pointer-coarse:h-9"],
    ["sm", "h-6", "pointer-coarse:h-8"],
    ["lg", "h-9", "pointer-coarse:h-10"],
    ["icon", "size-7", "pointer-coarse:size-9"],
    ["icon-sm", "size-6", "pointer-coarse:size-8"],
    ["icon-xs", "size-5", "pointer-coarse:size-9"],
  ] as const) {
    const classes = buttonVariants({ size }).split(" ");
    expect(classes).toContain(fine);
    expect(classes).toContain(coarse);
    expect(classes).toContain("font-normal");
    expect(classes).toContain("pointer-coarse:font-medium");
  }

  expect(COARSE_POINTER_INPUT_HEIGHT_CLASS).toBe(
    "h-7 pointer-coarse:h-9 max-md:pointer-coarse:h-10",
  );
});

it("keeps custom text-caption size alongside text color tokens in cn()", () => {
  const classes = cn("truncate text-caption text-subtle-foreground").split(" ");
  expect(classes).toContain("text-caption");
  expect(classes).toContain("text-subtle-foreground");

  const overridden = cn("text-caption text-sm text-subtle-foreground").split(
    " ",
  );

  expect(overridden).toContain("text-sm");
  expect(overridden).toContain("text-subtle-foreground");
  expect(overridden).not.toContain("text-caption");
});
