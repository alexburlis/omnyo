export const WORKFLOW_PACKAGE_MAX_BYTES = 256 * 1024;

export function assertJsonLimits(source: string): void {
  const containers: (Set<string> | null)[] = [];

  for (let index = 0; index < source.length; index += 1) {
    const token = source[index];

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

    if (token !== '"') continue;
    const start = index;
    index += 1;

    while (index < source.length && source[index] !== '"')
      index += source[index] === "\\" ? 2 : 1;

    if (index >= source.length) break;
    const members = containers.at(-1);

    if (!members) continue;
    const end = index + 1;

    while (/[ \t\r\n]/.test(source.charAt(index + 1))) index += 1;

    if (source[index + 1] !== ":") continue;
    const key: string = JSON.parse(source.slice(start, end));

    if (members.has(key))
      throw new Error("Workflow package has a duplicate JSON key.");
    members.add(key);
  }
}
