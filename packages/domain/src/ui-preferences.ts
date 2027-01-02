import { z } from "zod";
import { DEFAULT_SERVICE_TIER } from "./shared-types.js";

const UI_PREFERENCE_STRING_MAX_LENGTH = 1_024;

const UI_PREFERENCE_LIST_MAX_LENGTH = 10_000;

const sidebarOrganizationModeSchema = z.enum([
  "project",
  "chronological",
  "machine",
]);

export type SidebarOrganizationMode = z.infer<
  typeof sidebarOrganizationModeSchema
>;

const sidebarChronologicalSortSchema = z.enum([
  "updated",
  "created",
  "alpha",
  "none",
]);

const sidebarThreadGroupingSchema = z.union([z.literal("auto"), z.boolean()]);

const uiPreferenceStringSchema = z
  .string()
  .min(1)
  .max(UI_PREFERENCE_STRING_MAX_LENGTH);

const uiPreferenceStringListSchema = z
  .array(uiPreferenceStringSchema)
  .max(UI_PREFERENCE_LIST_MAX_LENGTH);

const sidebarHiddenGroupsSchema = z
  .array(uiPreferenceStringSchema.regex(/^(project|section|machine):\S+$/))
  .max(UI_PREFERENCE_LIST_MAX_LENGTH)
  .transform((value) => [...new Set(value)]);

export const MODEL_PICKER_FAVORITES_MAX = 24;

const modelPickerFavoriteSchema = z
  .object({
    providerId: uiPreferenceStringSchema,
    model: uiPreferenceStringSchema,
    reasoningLevel: uiPreferenceStringSchema,
    serviceTier: uiPreferenceStringSchema.default(DEFAULT_SERVICE_TIER),
  })
  .strict();

export type ModelPickerFavorite = z.output<typeof modelPickerFavoriteSchema>;

export function modelPickerFavoriteKey(favorite: ModelPickerFavorite): string {
  return [
    favorite.providerId,
    favorite.model,
    favorite.reasoningLevel,
    favorite.serviceTier,
  ].join("\0");
}

const modelPickerFavoritesSchema = z
  .array(modelPickerFavoriteSchema)
  .max(MODEL_PICKER_FAVORITES_MAX)
  .transform((favorites) => {
    const seen = new Set<string>();

    return favorites.filter((favorite) => {
      const key = modelPickerFavoriteKey(favorite);

      if (seen.has(key)) return false;
      seen.add(key);

      return true;
    });
  });

const modelPickerHiddenModelsSchema = z
  .record(uiPreferenceStringSchema, uiPreferenceStringListSchema)
  .transform((hiddenModels) => {
    const normalized: Record<string, string[]> = {};

    for (const [providerId, models] of Object.entries(hiddenModels)) {
      if (models.length > 0) normalized[providerId] = [...new Set(models)];
    }

    return normalized;
  });

export const UI_PREFERENCE_KEYS = [
  "sidebar.organizationMode",
  "sidebar.threadGrouping.environment",
  "sidebar.chronologicalSort",
  "sidebar.sortDirection",
  "sidebar.sectionOrder",
  "sidebar.manualSectionOrder",
  "sidebar.machineSectionOrder",
  "sidebar.hiddenGroups",
  "sidebar.footerOrder",
  "sidebar.hiddenFooterItems",
  "sidebar.pluginPanelOrder",
  "sidebar.visiblePluginPanels",
  "sidebar.pinnedTools",
  "sidebar.hiddenSpaces",
  "sidebar.railItems",
  "sidebar.railIconSize",
  "sidebar.threadListProvider",
  "infoPanel.collapsedSections",
  "modelPicker.favorites",
  "modelPicker.hiddenModels",
  "modelPicker.footerFavorites",
  "interface.detail",
  "interface.options",
] as const;

export type UiPreferenceKey = (typeof UI_PREFERENCE_KEYS)[number];

const uiPreferenceKeySchema = z.enum(UI_PREFERENCE_KEYS);

export function isUiPreferenceKey(value: string): value is UiPreferenceKey {
  return uiPreferenceKeySchema.safeParse(value).success;
}

interface UiPreferenceDefinition<Schema extends z.ZodTypeAny = z.ZodTypeAny> {
  schema: Schema;
  defaultValue: z.infer<Schema>;
  description: string;
}

function defineUiPreference<Schema extends z.ZodTypeAny>(
  schema: Schema,
  defaultValue: z.infer<Schema>,
  description: string,
): UiPreferenceDefinition<Schema> {
  return { schema, defaultValue, description };
}

export const uiPreferenceDefinitions = {
  "sidebar.organizationMode": defineUiPreference(
    sidebarOrganizationModeSchema,
    "chronological",
    "Legacy: unused sidebar layout preference retained for backward compatibility with older configs.",
  ),
  "sidebar.threadGrouping.environment": defineUiPreference(
    sidebarThreadGroupingSchema,
    "auto",
    "Legacy: unused sidebar layout preference retained for backward compatibility with older configs.",
  ),
  "sidebar.chronologicalSort": defineUiPreference(
    sidebarChronologicalSortSchema,
    "updated",
    "Legacy: unused sidebar layout preference retained for backward compatibility with older configs.",
  ),
  "sidebar.sortDirection": defineUiPreference(
    z.enum(["default", "ascending", "descending"]),
    "default",
    "Legacy: unused sidebar layout preference retained for backward compatibility with older configs.",
  ),
  "sidebar.sectionOrder": defineUiPreference(
    uiPreferenceStringListSchema,
    ["pinned", "projects", "threads"],
    "Legacy: unused sidebar layout preference retained for backward compatibility with older configs.",
  ),
  "sidebar.manualSectionOrder": defineUiPreference(
    uiPreferenceStringListSchema,
    ["pinned", "sections", "threads"],
    "Legacy: unused sidebar layout preference retained for backward compatibility with older configs.",
  ),
  "sidebar.machineSectionOrder": defineUiPreference(
    uiPreferenceStringListSchema,
    ["pinned", "machines", "threads"],
    "Legacy: unused sidebar layout preference retained for backward compatibility with older configs.",
  ),
  "sidebar.hiddenGroups": defineUiPreference(
    sidebarHiddenGroupsSchema,
    [],
    "Projects hidden in the project rail, using project:<id>.",
  ),
  "sidebar.footerOrder": defineUiPreference(
    uiPreferenceStringListSchema,
    [],
    "Order of built-in and plugin sidebar footer actions.",
  ),
  "sidebar.hiddenFooterItems": defineUiPreference(
    uiPreferenceStringListSchema,
    [],
    "Footer action IDs moved into the More menu, plus pinned:<key> entries for gear-menu actions added to the footer. Setting this list replaces it, so keep any pinned entries; reset clears both.",
  ),
  "sidebar.pluginPanelOrder": defineUiPreference(
    uiPreferenceStringListSchema,
    [],
    "Order of navigation entries in the sidebar navigation strip.",
  ),
  "sidebar.visiblePluginPanels": defineUiPreference(
    uiPreferenceStringListSchema.nullable(),
    null,
    "Navigation entries shown in the sidebar navigation strip; null shows every entry.",
  ),
  "sidebar.pinnedTools": defineUiPreference(
    uiPreferenceStringListSchema.nullable(),
    null,
    "Ordered tool panel keys pinned to the rail. Null uses the rail defaults.",
  ),
  "sidebar.railItems": defineUiPreference(
    uiPreferenceStringListSchema
      .transform((keys) => [...new Set(keys)])
      .nullable(),
    null,
    "Visible app IDs and tool panel keys in display order. Null uses existing pins or installed defaults.",
  ),
  "sidebar.railIconSize": defineUiPreference(
    z.number().int().min(75).max(125),
    100,
    "Preferred sidebar icon size as a percentage of the default.",
  ),
  "sidebar.hiddenSpaces": defineUiPreference(
    z
      .array(z.enum(["team", "canvas"]))
      .transform((spaces) => [...new Set(spaces)]),
    [],
    "Optional spaces hidden from the rail.",
  ),
  "sidebar.threadListProvider": defineUiPreference(
    uiPreferenceStringSchema.transform((value) =>
      value === "__builtin__" || value === "thread-list/thread-list"
        ? "chat-topics/topics"
        : value,
    ),
    "__automatic__",
    "Plugin that renders the sidebar thread list, or __automatic__ for the first installed thread list plugin other than the bundled chat-topics/topics, falling back to it. Legacy __builtin__ and thread-list/thread-list resolve to chat-topics/topics.",
  ),
  "infoPanel.collapsedSections": defineUiPreference(
    uiPreferenceStringListSchema,
    [],
    "Thread Info panel section ids that are collapsed, such as commits, uncommittedChanges, forks, or threadStorage.",
  ),
  "modelPicker.favorites": defineUiPreference(
    modelPickerFavoritesSchema,
    [],
    "Favorite provider, model, reasoning and speed combinations, in order, that the model picker offers as one-click choices.",
  ),
  "modelPicker.hiddenModels": defineUiPreference(
    modelPickerHiddenModelsSchema,
    {},
    "Models per provider that the model picker folds under More; search still finds them.",
  ),
  "modelPicker.footerFavorites": defineUiPreference(
    z.boolean(),
    true,
    "Whether desktop composers show model favorites as a one-click switcher; false keeps only the model button.",
  ),
  "interface.options": defineUiPreference(
    z.partialRecord(
      z.enum([
        "usage",
        "presence",
        "autoFocus",
        "contextUsage",
        "idleDetails",
        "idleTerminal",
        "apps",
        "machines",
        "feedback",
        "header",
        "composer",
        "machineName",
        "workingTime",
        "liveSteps",
        "stepGroups",
        "stepTime",
        "turnTime",
        "changes",
        "completedAt",
        "referenceDetails",
        "chatAge",
        "chatContext",
        "chatStep",
        "gitNumber",
        "gitStatus",
      ]),
      z.boolean(),
    ),
    {},
    "Individual interface choices that override the selected preset.",
  ),
  "interface.detail": defineUiPreference(
    z.enum(["minimalist", "detailed"]).nullable(),
    null,
    "Preferred interface density selected during onboarding or Settings; null uses the device default.",
  ),
} as const satisfies Record<UiPreferenceKey, UiPreferenceDefinition>;

export type UiPreferenceValue<Key extends UiPreferenceKey> = z.infer<
  (typeof uiPreferenceDefinitions)[Key]["schema"]
>;

export type UiPreferenceValues = {
  [Key in UiPreferenceKey]: UiPreferenceValue<Key>;
};

export function getUiPreferenceDefault<Key extends UiPreferenceKey>(
  key: Key,
): UiPreferenceValue<Key> {
  return uiPreferenceDefinitions[key].defaultValue as UiPreferenceValue<Key>;
}

export const defaultUiPreferences: UiPreferenceValues = Object.fromEntries(
  UI_PREFERENCE_KEYS.map((key) => [key, getUiPreferenceDefault(key)]),
) as UiPreferenceValues;

export type UiPreferenceParseResult<Key extends UiPreferenceKey> =
  | { success: true; value: UiPreferenceValue<Key> }
  | { success: false; message: string };

export function parseUiPreferenceValue<Key extends UiPreferenceKey>(
  key: Key,
  value: unknown,
): UiPreferenceParseResult<Key> {
  const schema: z.ZodTypeAny = uiPreferenceDefinitions[key].schema;
  const parsed = schema.safeParse(value);

  if (parsed.success) {
    return { success: true, value: parsed.data as UiPreferenceValue<Key> };
  }

  return {
    success: false,
    message: parsed.error.issues.map((issue) => issue.message).join("; "),
  };
}

export function describeUiPreference(key: UiPreferenceKey): string {
  return uiPreferenceDefinitions[key].description;
}

export interface UiPreferenceEntry<
  Key extends UiPreferenceKey = UiPreferenceKey,
> {
  revision: number;
  value: UiPreferenceValue<Key>;
}

export type UiPreferenceEntries = {
  [Key in UiPreferenceKey]: UiPreferenceEntry<Key>;
};
