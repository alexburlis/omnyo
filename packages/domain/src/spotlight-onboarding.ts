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

export function spotlightRecommendation(label: string, category: string) {
  const recommended =
    category === "omnyo" &&
    /^~\/(?:\.omnyo(?:-dev|-machines\/[^/]+)?|Library\/Application Support\/(?:Omnyo(?: Private)?|omnyo-private-releases|omnyo-project-actions|dev\.omnyo\.desktop))$/u.test(
      label,
    );

  if (
    !recommended &&
    !/^~\/(?:\.agents|\.codex|\.claude|\.gemini|\.cache|\.npm|\.pnpm-store|\.yarn|\.gradle|Library\/Developer\/Xcode\/DerivedData)$/u.test(
      label,
    )
  )
    return null;

  return recommended;
}

export function spotlightChoices(status: SpotlightStatus) {
  return status.recommendedFolders
    .flatMap(({ path, label, category, excluded }) => {
      if ((status.exclusionsReadable && excluded) || /[\r\n\0]/u.test(path))
        return [];

      const recommended = spotlightRecommendation(label, category);

      if (recommended === null) return [];

      return [{ path, label, recommended }];
    })
    .sort((a, b) => Number(b.recommended) - Number(a.recommended));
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
