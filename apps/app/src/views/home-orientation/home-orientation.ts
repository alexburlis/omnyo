export function homeGreetingText(
  hour: number,
  firstName: string | null,
): string {
  const period =
    hour >= 5 && hour < 12
      ? "morning"
      : hour >= 12 && hour < 18
        ? "afternoon"
        : "evening";

  return firstName === null ? `Good ${period}` : `Good ${period}, ${firstName}`;
}

export interface HomeOwnerAccount {
  name: string;
  githubLogin: string | null;
  handle: string | null;
}

function foldHandle(value: string): string {
  return value.trim().replace(/^@/, "").toLowerCase();
}

export function ownerFirstName(account: HomeOwnerAccount): string | null {
  const name = account.name.trim();

  const isHandle = [account.githubLogin, account.handle].some(
    (handle) => handle !== null && foldHandle(handle) === foldHandle(name),
  );

  if (isHandle || name.includes("@")) return null;

  const first = name.split(/\s+/)[0];

  return first === undefined || first === "" ? null : first;
}
