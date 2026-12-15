export const gateFamilies = ["file", "host", "http", "command"] as const;

export const maxGateLength = 400;

export const maxFieldLength = 256;

export const maxTestArgs = 64;

export function eventField(s: string) {
  return s.length >= 1 && s.length <= maxFieldLength && s.trim() === s;
}

export function repositoryFile(s: string) {
  return (
    eventField(s) &&
    !/[\\:\x00-\x1f]/u.test(s) &&
    s
      .split("/")
      .every((p) => !!p && ![".", "..", ".git"].includes(p.toLowerCase()))
  );
}
