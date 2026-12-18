interface SpotlightFolder {
  path: string;
  label: string;
  category: string;
  excluded: boolean;
}

interface SpotlightStatus {
  exclusionsReadable: boolean;
  recommendedFolders: readonly SpotlightFolder[];
}

export type SpotlightChoiceGroupId = "omnyo" | "agents" | "caches";

export interface SpotlightChoice {
  path: string;
  label: string;
  recommended: boolean;
  group: SpotlightChoiceGroupId;
}

export interface SpotlightChoiceGroup {
  id: SpotlightChoiceGroupId;
  title: string;
  subtitle: string;
  recommended: boolean;
  folders: SpotlightChoice[];
}

const AGENT_CHOICE_PATTERN = /^~\/(?:\.agents|\.codex|\.claude|\.gemini)$/u;

const OPTIONAL_CACHE_CHOICE_PATTERN =
  /^~\/(?:\.cache|\.npm|\.pnpm-store|\.yarn|\.gradle|Library\/Developer\/Xcode\/DerivedData)$/u;

export function spotlightRecommendation(label: string, category: string) {
  const recommended =
    category === "omnyo" &&
    /^~\/(?:\.omnyo(?:-dev|-machines\/[^/]+)?|Library\/Application Support\/(?:Omnyo(?: Private)?|omnyo-private-releases|omnyo-project-actions|dev\.omnyo\.desktop))$/u.test(
      label,
    );

  if (
    !recommended &&
    !AGENT_CHOICE_PATTERN.test(label) &&
    !OPTIONAL_CACHE_CHOICE_PATTERN.test(label)
  )
    return null;

  return recommended;
}

function classifySpotlightChoiceGroup(
  label: string,
  recommended: boolean,
): SpotlightChoiceGroupId {
  if (recommended) return "omnyo";

  if (AGENT_CHOICE_PATTERN.test(label)) return "agents";

  return "caches";
}

function formatSpotlightGroupFolderPreview(label: string): string {
  if (label === "~/Library/Developer/Xcode/DerivedData") {
    return "Xcode DerivedData";
  }

  return label.startsWith("~/") ? label.slice(2) : label;
}

export function spotlightChoices(status: SpotlightStatus): SpotlightChoice[] {
  return status.recommendedFolders
    .flatMap(({ path, label, category, excluded }) => {
      if ((status.exclusionsReadable && excluded) || /[\r\n\0]/u.test(path))
        return [];

      const recommended = spotlightRecommendation(label, category);

      if (recommended === null) return [];

      return [
        {
          path,
          label,
          recommended,
          group: classifySpotlightChoiceGroup(label, recommended),
        },
      ];
    })
    .sort((a, b) => Number(b.recommended) - Number(a.recommended));
}

const SPOTLIGHT_GROUP_ORDER: readonly SpotlightChoiceGroupId[] = [
  "omnyo",
  "agents",
  "caches",
];

export function groupSpotlightChoices(
  choices: readonly SpotlightChoice[],
): SpotlightChoiceGroup[] {
  const buckets: Record<SpotlightChoiceGroupId, SpotlightChoice[]> = {
    omnyo: [],
    agents: [],
    caches: [],
  };

  for (const choice of choices) {
    buckets[choice.group].push(choice);
  }

  const groups: SpotlightChoiceGroup[] = [];

  for (const id of SPOTLIGHT_GROUP_ORDER) {
    const folders = buckets[id];

    if (folders.length === 0) continue;

    if (id === "omnyo") {
      groups.push({
        id,
        title: "Omnyo",
        subtitle: "Logs, databases, and caches",
        recommended: true,
        folders,
      });
    } else if (id === "agents") {
      groups.push({
        id,
        title: "Coding agents",
        subtitle: folders
          .map((folder) => formatSpotlightGroupFolderPreview(folder.label))
          .join(", "),
        recommended: false,
        folders,
      });
    } else {
      groups.push({
        id,
        title: "Package & build caches",
        subtitle: folders
          .map((folder) => formatSpotlightGroupFolderPreview(folder.label))
          .join(", "),
        recommended: false,
        folders,
      });
    }
  }

  return groups;
}

export function spotlightVerified(
  status: SpotlightStatus,
  paths: readonly string[],
) {
  return (
    status.exclusionsReadable &&
    paths.length > 0 &&
    paths.every((path) =>
      status.recommendedFolders.some(
        (folder) => folder.path === path && folder.excluded,
      ),
    )
  );
}
