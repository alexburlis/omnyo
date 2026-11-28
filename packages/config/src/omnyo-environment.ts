function normalizeKey(key: string): string {
  return process.platform === "win32" ? key.toUpperCase() : key;
}

export function readEnvironmentValue(args: {
  env: NodeJS.ProcessEnv;
  name: string;
}): string | undefined {
  let result: string | undefined;

  for (const [key, value] of Object.entries(args.env)) {
    if (normalizeKey(key) !== args.name || value === undefined) continue;

    if (result !== undefined && result !== value) {
      throw new Error(`Conflicting environment values for ${args.name}`);
    }

    result = value;
  }

  return result;
}
