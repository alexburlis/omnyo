export const WORKFLOW_PACKAGE_MAX_BYTES = 256 * 1024;

export function assertJsonLimits(source: string): void {
  const containers: (Set<string> | null)[] = [];

  for (const match of source.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]]/gs)) {
    const token = match[0];

    if (token === "{" || token === "[") {
      if (containers.length === 16)
        throw new Error("Workflow package nesting exceeds 16 levels.");
      containers.push(token === "{" ? new Set() : null);
      continue;
    }

    if (token === "}" || token === "]") {
      containers.pop();
      continue;
    }

    const members = containers.at(-1);

    if (!members) continue;
    let end = match.index + token.length;

    while (/[ \t\r\n]/.test(source.charAt(end))) end += 1;

    if (source.charAt(end) !== ":") continue;
    const key: string = JSON.parse(token);

    if (members.has(key))
      throw new Error("Workflow package has a duplicate JSON key.");
    members.add(key);
  }
}
