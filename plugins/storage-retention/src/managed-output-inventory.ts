import path from "node:path";

type Member = {
  relative: string;
  kind: "file" | "directory" | "symlink";
  size: string;
  nlink: string;
};

type Fingerprint = {
  members: Member[];
  bytes: number;
  directory: boolean;
  sha256: string;
};

export function outputInventory(
  entries: Member[],
  protectedPath: (relative: string) => boolean,
  inspect: (relative: string) => Promise<Fingerprint>,
) {
  const filesBySize = new Map<string, string[]>();
  const inspected = new Map<string, Fingerprint>();
  const outstanding = new Set<string>();
  const eligible = new Set<string>();
  let unsafeEntries = 0;

  for (const entry of entries) {
    const relative = entry.relative;

    if (!relative) continue;

    if (
      entry.kind === "symlink" ||
      (entry.kind === "file" && entry.nlink !== "1") ||
      protectedPath(relative)
    ) {
      unsafeEntries++;
      continue;
    }

    eligible.add(relative);

    if (entry.kind !== "file") continue;
    outstanding.add(relative);
    const files = filesBySize.get(entry.size) ?? [];
    files.push(relative);
    filesBySize.set(entry.size, files);
  }

  async function agrees(relative: string, keeper: Fingerprint) {
    if (!eligible.has(relative) || keeper.bytes === 0) return false;
    let source = inspected.get(relative);

    if (!source) {
      source = await inspect(relative);
      inspected.set(relative, source);
    }

    return (
      source.directory === keeper.directory &&
      source.bytes === keeper.bytes &&
      source.sha256 === keeper.sha256
    );
  }

  function account(relative: string, keeper: Fingerprint) {
    for (const member of keeper.members) {
      if (member.kind === "file")
        outstanding.delete(path.join(relative, member.relative));
    }
  }

  async function mapped(source: string, keeper: Fingerprint) {
    const relative = source.split("/").join(path.sep);

    if (!(await agrees(relative, keeper))) return false;
    account(relative, keeper);

    return true;
  }

  async function historical(keeper: Fingerprint) {
    const anchor = keeper.members.find(
      (member) => member.kind === "file" && member.size !== "0",
    );

    if (!anchor) return { kind: "missing" } as const;

    const suffix = keeper.directory ? path.sep + anchor.relative : "";
    let found: string | undefined;

    for (const candidate of filesBySize.get(anchor.size) ?? []) {
      if (!candidate.endsWith(suffix)) continue;
      const relative = candidate.slice(0, candidate.length - suffix.length);

      if (!(await agrees(relative, keeper))) continue;

      if (found !== undefined) return { kind: "ambiguous" } as const;
      found = relative;
    }

    if (found === undefined) return { kind: "missing" } as const;
    account(found, keeper);

    return {
      kind: "unique",
      sourceRelativePath: found.split(path.sep).join("/"),
    } as const;
  }

  return {
    mapped,
    historical,
    unsafeEntries,
    unaccounted: () => outstanding.size,
  };
}
