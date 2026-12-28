/**
 * The index of the design system: which shared component answers which need,
 * and where its page is. `catalog-manifest.test.ts` fails when a shared
 * component is in neither list, or when an entry names a story that does not
 * exist.
 */

export const CATALOG_FAMILIES = [
  "Actions",
  "Fields",
  "Pickers",
  "Rows and lists",
  "Navigation",
  "Panels",
  "Dialogs and sheets",
  "Menus and popovers",
  "Notices",
  "Loading, empty and error",
  "Media",
  "Agent questions and progress",
] as const;

export type CatalogFamily = (typeof CATALOG_FAMILIES)[number];

export interface CatalogEntry {
  id: string;
  title: string;
  family: CatalogFamily | "Pattern" | "Foundation";
  /** What the reader is trying to do, in one sentence. */
  need: string;
  /** `@omnyo/shared-ui/<module>` in the app, `@/components/ui/<module>` in a plugin. */
  modules: readonly string[];
  /** The Ladle story id of the page. */
  story: string;
}

function component(
  family: CatalogFamily,
  id: string,
  title: string,
  need: string,
  modules: readonly string[] = [id],
): CatalogEntry {
  return {
    id,
    title,
    family,
    need,
    modules,
    story: `components--${id}--overview`,
  };
}

function pattern(id: string, title: string, need: string): CatalogEntry {
  return {
    id,
    title,
    family: "Pattern",
    need,
    modules: [],
    story: `patterns--${id}--overview`,
  };
}

function foundation(id: string, title: string, need: string): CatalogEntry {
  return {
    id,
    title,
    family: "Foundation",
    need,
    modules: [],
    story: `foundations--${id}`,
  };
}

export const CATALOG: readonly CatalogEntry[] = [
  foundation("color", "Color", "Pick a surface, text or status color."),
  foundation("type", "Type", "Pick a text size and emphasis."),
  foundation(
    "size-and-shape",
    "Size and shape",
    "Pick a control height, hit area, icon size, spacing or corner radius.",
  ),
  foundation(
    "elevation",
    "Elevation",
    "Pick a shadow, a raised edge or a layer.",
  ),
  foundation(
    "states",
    "States",
    "Show hover, press, focus, selection and errors the same way everywhere.",
  ),
  foundation("motion", "Motion", "Pick a duration and a curve."),

  pattern(
    "list-panel",
    "List panel",
    "Search a list in a panel, with its loading, empty and error states.",
  ),
  pattern(
    "chat-toolbar",
    "Chat toolbar",
    "Put choices and the send action under a text area, like the composer.",
  ),
  pattern(
    "attachments",
    "Attachments",
    "Show files being added, uploaded, retried and removed.",
  ),
  pattern(
    "review-panel",
    "Compact review panel",
    "Review changes one by one in a narrow side panel.",
  ),

  component("Actions", "button", "Button", "Let someone do something."),
  component(
    "Actions",
    "copy-button",
    "Copy button",
    "Copy text and confirm it in place.",
  ),

  component("Fields", "text-field", "Text field", "Take one line of text.", [
    "input",
    "label",
  ]),
  component("Fields", "textarea", "Text area", "Take several lines of text."),
  component(
    "Fields",
    "search-field",
    "Search field",
    "Filter or search what is next to it.",
  ),
  component(
    "Fields",
    "checkbox",
    "Checkbox",
    "Turn on any number of options, applied on save.",
  ),
  component(
    "Fields",
    "radio-group",
    "Radio group",
    "Choose one option when each needs an explanation.",
  ),
  component(
    "Fields",
    "switch",
    "Switch",
    "Turn one setting on or off, applied at once.",
  ),
  component("Fields", "slider", "Slider", "Set a value by feel, in a range."),
  component(
    "Fields",
    "file-drop-zone",
    "File drop zone",
    "Take one or more files, dropped or chosen.",
  ),
  component(
    "Fields",
    "inline-rename",
    "Inline rename",
    "Rename something where its name is shown.",
    ["inline-rename", "inline-rename-editor"],
  ),

  component(
    "Pickers",
    "select",
    "Select",
    "Choose one of a known list in a form.",
  ),
  component(
    "Pickers",
    "segmented-control",
    "Segmented control",
    "Switch between two to five views or modes.",
  ),
  component(
    "Pickers",
    "toggle-group",
    "Toggle group",
    "Turn related options on or off, side by side.",
    ["toggle-group", "toggle"],
  ),
  component(
    "Pickers",
    "command",
    "Command list",
    "Search a long list and choose with the keyboard.",
    ["command", "option-display"],
  ),

  component(
    "Rows and lists",
    "list-row",
    "List row",
    "Pick the item that the rest of a panel shows.",
  ),
  component(
    "Rows and lists",
    "status-row",
    "Status row",
    "Show a thing, its state, details and actions on one line.",
    ["status-row", "status-dot", "meta-chip"],
  ),
  component(
    "Rows and lists",
    "resource-list",
    "Resource list",
    "Browse, search and filter a collection on a full page.",
    ["resource-list", "resource-pagination", "row-actions"],
  ),
  component(
    "Rows and lists",
    "badge",
    "Badge",
    "Label something with a word.",
    ["badge"],
  ),

  component(
    "Navigation",
    "navigation-strip",
    "Navigation strip",
    "Switch between an app's top-level places, with badges.",
    ["nav-strip", "navigation-icons"],
  ),
  component(
    "Navigation",
    "tabs",
    "Tabs",
    "Switch between sections of one page.",
  ),
  component(
    "Navigation",
    "step-indicator",
    "Steps",
    "Show progress through a flow and move between its steps.",
    ["step-indicator", "step-transition"],
  ),

  component(
    "Panels",
    "card",
    "Card",
    "Group related content on a raised, sunken or clickable surface.",
    ["card", "layout"],
  ),
  component(
    "Panels",
    "section-header",
    "Section",
    "Title a group, count it and let it fold.",
    ["section-header", "collapsible"],
  ),
  component(
    "Panels",
    "prompt-stack-disclosure",
    "Composer stack",
    "Fold a list that sits on top of the composer.",
  ),

  component(
    "Dialogs and sheets",
    "dialog",
    "Dialog",
    "Ask for input or a decision before anything else. A sheet on phones.",
    ["dialog", "responsive-overlay"],
  ),
  component(
    "Dialogs and sheets",
    "confirm-delete-dialog",
    "Confirmation",
    "Confirm an action that cannot be undone.",
  ),
  component(
    "Dialogs and sheets",
    "rename-dialog",
    "Rename dialog",
    "Rename something that has no name on screen to edit.",
  ),

  component(
    "Menus and popovers",
    "dropdown-menu",
    "Dropdown menu",
    "Offer actions or options from a button.",
    ["dropdown-menu", "action-menu-items"],
  ),
  component(
    "Menus and popovers",
    "context-menu",
    "Context menu",
    "Offer the same actions on right-click or long press.",
    [
      "context-menu",
      "responsive-context-menu",
      "compact-long-press-menu",
      "native-context-menu",
    ],
  ),
  component(
    "Menus and popovers",
    "popover",
    "Popover",
    "Show controls or details next to what opened them.",
    ["popover", "hover-card"],
  ),
  component(
    "Menus and popovers",
    "tooltip",
    "Tooltip",
    "Name an icon-only control.",
  ),
  component(
    "Menus and popovers",
    "kbd",
    "Keyboard hint",
    "Show the shortcut for an action.",
  ),

  component(
    "Notices",
    "notice",
    "Notice",
    "Tell someone about a problem or result, next to what it affects.",
  ),

  component(
    "Loading, empty and error",
    "skeleton",
    "Loading",
    "Hold the place of content that is still loading.",
    ["skeleton", "delayed-loading"],
  ),
  component(
    "Loading, empty and error",
    "progress",
    "Progress",
    "Show how far along a task is.",
  ),
  component(
    "Loading, empty and error",
    "empty-state",
    "Empty state",
    "Say why there is nothing here and what to do next.",
  ),
  component(
    "Loading, empty and error",
    "load-error",
    "Load error",
    "Say that content could not load, and offer to retry.",
  ),
  component(
    "Loading, empty and error",
    "success-check",
    "Success check",
    "Confirm that a longer task finished.",
  ),

  component("Media", "icon", "Icon", "Draw a glyph at the interface weight."),
  component("Media", "avatar", "Avatar", "Show a person or a plugin.", [
    "avatar",
    "plugin-icon",
  ]),
  component(
    "Media",
    "attachment-chip",
    "Attachment chip",
    "Show one file and how its upload is going.",
  ),

  component(
    "Agent questions and progress",
    "question-form",
    "Question form",
    "Let someone answer an agent.",
  ),
  component(
    "Agent questions and progress",
    "workflow-progress",
    "Workflow progress",
    "Show the phases of a running workflow.",
  ),
];

const CLASS_NAMES =
  "Class names. The components that use them show the result.";

const BEHAVIOUR = "Behaviour with nothing of its own to draw.";

const STOCK =
  "Unused shadcn stock, published so that plugins can install it. Prefer";

/** Shared modules with no page, and why. */
export const CATALOG_EXCLUSIONS: Readonly<Record<string, string>> = {
  accordion: `${STOCK} Section.`,
  "activity-row-styles": CLASS_NAMES,
  "spinner.css": CLASS_NAMES,
  alert: "Superseded by Notice. Six plugin files still import it.",
  "alert-dialog": `${STOCK} Confirmation.`,
  "aspect-ratio": `${STOCK} the aspect-* utilities.`,
  "branch-picker-primitives":
    "Parts of the branch picker. See Pickers, Branch picker.",
  breadcrumb: `${STOCK} a page header.`,
  calendar: `${STOCK} a native date field.`,
  carousel: "One use, in onboarding. Not a general component yet.",
  chart: `${STOCK} the charts in the Stats plugin.`,
  "chrome-style-tokens": CLASS_NAMES,
  "coarse-pointer-sizing": CLASS_NAMES,
  "context-selection": BEHAVIOUR,
  drawer: `${STOCK} Dialog, which is a sheet on phones.`,
  "focus-ring": CLASS_NAMES,
  form: `${STOCK} Text field with aria-invalid.`,
  "glass-toast": "The toast surface appears in Foundations, Color.",
  "hover-reveal": CLASS_NAMES,
  "hooks/use-browser-dimming-modal": BEHAVIOUR,
  "hooks/use-compact-viewport": BEHAVIOUR,
  "hooks/use-document-visibility": BEHAVIOUR,
  "hooks/use-media-query": BEHAVIOUR,
  "hooks/use-minute-now": BEHAVIOUR,
  "hooks/use-pointer-coarse": BEHAVIOUR,
  "icon-extended": "Extra glyphs. Icon lists them.",
  "icon-registry": BEHAVIOUR,
  "image-lightbox": "Full-window image viewer. See App parts, Image lightbox.",
  "input-otp": `${STOCK} Text field.`,
  "lib/portal-scope": BEHAVIOUR,
  "lib/random-uuid": BEHAVIOUR,
  "lib/utils": BEHAVIOUR,
  "machine-platform-icon":
    "Platform marks inherit text colour. See Foundations, Color.",
  "mcp-elicitation-field": "Drawn by the MCP elicitation form.",
  "mcp-elicitation-form":
    "Needs a live MCP request. See Plugins, Codex MCP elicitation.",
  "menu-item-hover": BEHAVIOUR,
  "design-tokens": CLASS_NAMES,
  "control-styles": CLASS_NAMES,
  "surface-styles": CLASS_NAMES,
  "menu-styles": CLASS_NAMES,
  menubar: `${STOCK} Dropdown menu.`,
  motion: "Constants. See Foundations, Motion.",
  "native-presentation-context": BEHAVIOUR,
  "navigation-menu": `${STOCK} Navigation strip.`,
  "overlay-trigger": BEHAVIOUR,
  pagination: `${STOCK} Resource list, which has its own.`,
  "question-form-host": BEHAVIOUR,
  "question-form-state": BEHAVIOUR,
  resizable: `${STOCK} the app's own panes.`,
  "resource-edit-prompt": BEHAVIOUR,
  "resource-route-label": BEHAVIOUR,
  "scroll-area": `${STOCK} native scrolling.`,
  separator: `${STOCK} a border or divide-y.`,
  sheet: `${STOCK} Dialog, which is a sheet on phones.`,
  "sidebar-customize-panel": "One app panel. See Sidebar, Shell.",
  "sidebar-hover-actions": CLASS_NAMES,
  "sidebar-row-classes": CLASS_NAMES,
  "sidebar-visibility-customize": "One app panel. See Sidebar, Shell.",
  "sortable-motion": BEHAVIOUR,
  table: `${STOCK} Resource list.`,
  "thread-list-empty-state": "One app list. See Sidebar, Thread list states.",
  "use-dialog-state": BEHAVIOUR,
  "use-drag-click-suppression": BEHAVIOUR,
  "use-reorder-dnd": BEHAVIOUR,
  "use-sidebar-reorder-dnd": BEHAVIOUR,
  "video-preview": "Inline video preview card. Internal shared media helper.",
  "voice-input-textarea":
    "Needs a microphone session. See Promptbox, Prompt box internal.",
};

export function catalogEntry(id: string): CatalogEntry {
  const entry = CATALOG.find((candidate) => candidate.id === id);

  if (entry === undefined) {
    throw new Error(`"${id}" is not in the catalog manifest`);
  }

  return entry;
}

export type Consumer = "app" | "plugin";

/** Imports in the app and in a plugin name the same file. */
export function importsFor(source: string, consumer: Consumer): string {
  if (consumer === "app") return source;

  return source
    .replaceAll("@omnyo/shared-ui/lib/", "@/lib/")
    .replaceAll("@omnyo/shared-ui/", "@/components/ui/");
}
