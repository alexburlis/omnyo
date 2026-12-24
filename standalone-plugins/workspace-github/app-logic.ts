import type { PluginRpcResult } from "@omnyo/plugin-sdk/app";
import type { githubRpcContract } from "./server.js";

export type Item = PluginRpcResult<(typeof githubRpcContract)["listItems"]>["items"][number];

export type Route =
  | { view: "list" }
  | { view: "new" }
  | { view: "issue"; repo: string; number: number }
  | {
      view: "pull";
      repo: string;
      number: number;
      taskId?: string;
      review?: "conversation" | "files";
    };

export function parseSubPath(subPath: string): Route {
  const parts = subPath.split("/").filter((part) => part.length > 0);
  const suffix = parts.at(-1);

  if (
    parts[0] === "pulls" &&
    (parts.length === 5 || parts.length === 7) &&
    (suffix === "conversation" || suffix === "files")
  ) {
    const parent = parseSubPath(parts.slice(0, -1).join("/"));

    if (parent.view === "pull") return { ...parent, review: suffix };
  }

  if (
    parts[0] === "pulls" &&
    parts.length === 6 &&
    parts[4] === "work" &&
    /^[\w-]{1,256}$/.test(parts[5]) &&
    /^[1-9]\d*$/.test(parts[3]) &&
    Number.isSafeInteger(Number(parts[3]))
  ) {
    return {
      view: "pull",
      repo: parts[1] + "/" + parts[2],
      number: Number(parts[3]),
      taskId: parts[5],
    };
  }

  if ((parts[0] === "pulls" || parts[0] === "issues") && parts.length === 4) {
    const number = Number(parts[3]);

    if (Number.isInteger(number) && number > 0) {
      return {
        view: parts[0] === "pulls" ? "pull" : "issue",
        repo: `${parts[1]}/${parts[2]}`,
        number,
      };
    }
  }

  if (parts[0] === "new") return { view: "new" };

  return { view: "list" };
}

export function routeToSubPath(route: Route): string {
  switch (route.view) {
    case "list":
      return "";
    case "new":
      return "new";
    case "issue":
      return `issues/${route.repo}/${route.number}`;
    case "pull":
      return (
        `pulls/${route.repo}/${route.number}` +
        (route.taskId ? "/work/" + route.taskId : "") +
        (route.review ? "/" + route.review : "")
      );
  }
}

interface ParsedQuery {
  kind?: Item["kind"];
  states: string[];
  assignees: string[];
  authors: string[];
  labels: string[];
  repos: string[];
  noAssignee: boolean;
  noLabel: boolean;
  text: string[];
}

function tokenizeQuery(query: string): string[] {
  return query.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
}

function unquote(value: string): string {
  return value.replace(/"/g, "");
}

const STATE_VALUES = new Map(
  Object.entries({
    all: "ALL",
    open: "OPEN",
    closed: "CLOSED",
    merged: "MERGED",
  }),
);

export function parseQuery(query: string): ParsedQuery {
  const parsed: ParsedQuery = {
    states: [],
    assignees: [],
    authors: [],
    labels: [],
    repos: [],
    noAssignee: false,
    noLabel: false,
    text: [],
  };

  for (const token of tokenizeQuery(query)) {
    const idx = token.indexOf(":");
    const key = idx > 0 ? token.slice(0, idx).toLowerCase() : "";
    const value = idx > 0 ? unquote(token.slice(idx + 1)) : "";

    if (idx > 0 && value.length === 0) continue;

    const kind = value.toLowerCase();

    if ((key === "is" || key === "type") && (kind === "pr" || kind === "issue")) {
      parsed.kind = kind;
    } else if (key === "is" || key === "state") {
      parsed.states.push(STATE_VALUES.get(value.toLowerCase()) ?? value.toUpperCase());
    } else if (key === "assignee") {
      parsed.assignees.push(value.toLowerCase());
    } else if (key === "author") {
      parsed.authors.push(value.toLowerCase());
    } else if (key === "label") {
      parsed.labels.push(value.toLowerCase());
    } else if (key === "repo") {
      parsed.repos.push(value.toLowerCase());
    } else if (key === "no") {
      if (value.toLowerCase() === "assignee") parsed.noAssignee = true;

      if (value.toLowerCase() === "label") parsed.noLabel = true;
    } else {
      parsed.text.push(unquote(token).toLowerCase());
    }
  }

  return parsed;
}

export function clearQualifier(query: string, field: "kind" | "state"): string {
  const pattern =
    field === "kind"
      ? /^(?:is|type):"?(?:issue|pr)"?$/iu
      : /^(?:is|state):"?(?:open|closed|merged|all)"?$/iu;

  return tokenizeQuery(query)
    .filter((token) => !pattern.test(token))
    .join(" ");
}

export function matchesState(item: Item, states: string[]): boolean {
  return (
    states.length === 0 ||
    states.includes("ALL") ||
    states.includes(item.state) ||
    (item.state === "MERGED" && states.includes("CLOSED"))
  );
}

export function matchesQuery(item: Item, query: ParsedQuery, viewer: string | null): boolean {
  if (query.kind && query.kind !== item.kind) return false;

  if (!matchesState(item, query.states)) return false;

  if (query.assignees.length > 0) {
    const wanted = query.assignees.map((login) =>
      login === "@me" ? (viewer?.toLowerCase() ?? "\u0000") : login,
    );

    if (!item.assignees.some((login) => wanted.includes(login.toLowerCase()))) {
      return false;
    }
  }

  if (query.authors.length > 0) {
    const author = item.author.toLowerCase();

    const wanted = query.authors.map((login) =>
      login === "@me" ? (viewer?.toLowerCase() ?? "\u0000") : login,
    );

    if (!wanted.includes(author)) return false;
  }

  if (query.labels.length > 0) {
    const labels = item.labels.map((label) => label.toLowerCase());

    if (!query.labels.every((label) => labels.includes(label))) return false;
  }

  if (query.repos.length > 0 && !query.repos.includes(item.repo.toLowerCase())) {
    return false;
  }

  if (query.noAssignee && item.assignees.length > 0) return false;

  if (query.noLabel && item.labels.length > 0) return false;

  if (query.text.length > 0) {
    const haystack = `${item.title} #${item.number} ${item.repo}`.toLowerCase();

    if (!query.text.every((term) => haystack.includes(term))) return false;
  }

  return true;
}

export type SuggestionIcon =
  | { kind: "state"; itemKind: "issue" | "pr"; state: string }
  | { kind: "avatar"; login: string };

export interface Suggestion {
  insert: string;
  label: string;
  hint?: string;
  icon?: SuggestionIcon;
}

const QUALIFIER_KEYS: Array<{ key: string; hint: string }> = [
  { key: "is:", hint: "pr, issue, open, closed, merged" },
  { key: "state:", hint: "open or closed" },
  { key: "repo:", hint: "in repository" },
  { key: "author:", hint: "opened by, or @me" },
  { key: "label:", hint: "has label" },
  { key: "assignee:", hint: "assigned user, or @me" },
  { key: "no:", hint: "missing — assignee, label" },
];

function quoteValue(value: string): string {
  return /\s/.test(value) ? `"${value}"` : value;
}

export function buildSuggestions(
  token: string,
  vocab: { users: string[]; labels: string[]; repos: string[] },
  viewer: string | null,
): Suggestion[] {
  const idx = token.indexOf(":");

  if (idx <= 0) {
    const prefix = token.toLowerCase();

    return QUALIFIER_KEYS.flatMap((entry) =>
      entry.key.startsWith(prefix)
        ? [{ insert: entry.key, label: entry.key, hint: entry.hint }]
        : [],
    );
  }

  const key = token.slice(0, idx).toLowerCase();
  const partial = unquote(token.slice(idx + 1)).toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(partial);

  if (key === "is" || key === "state") {
    const states = [...(key === "is" ? ["pr", "issue"] : []), "open", "closed", "merged", "all"];

    return states.flatMap((state) =>
      matches(state)
        ? [
            {
              insert: `${key}:${state} `,
              label: state,
              icon: {
                kind: "state",
                itemKind: state === "issue" ? "issue" : "pr",
                state: STATE_VALUES.get(state) ?? "OPEN",
              },
            },
          ]
        : [],
    );
  }

  if (key === "assignee" || key === "author") {
    const users = ["@me", ...vocab.users];

    return users.flatMap((login) => {
      if (!matches(login)) return [];
      const avatarLogin = login === "@me" ? viewer : login;

      const icon: SuggestionIcon | undefined =
        avatarLogin === null ? undefined : { kind: "avatar", login: avatarLogin };

      const suggestion: Suggestion = {
        insert: `${key}:${login} `,
        label: login === "@me" && viewer !== null ? `@me (${viewer})` : login,
      };

      if (icon !== undefined) suggestion.icon = icon;

      return [suggestion];
    });
  }

  if (key === "label") {
    return vocab.labels.flatMap((label) =>
      matches(label) ? [{ insert: `${key}:${quoteValue(label)} `, label }] : [],
    );
  }

  if (key === "repo") {
    return vocab.repos.flatMap((repo) =>
      matches(repo)
        ? [
            {
              insert: `${key}:${repo} `,
              label: repo,
            },
          ]
        : [],
    );
  }

  if (key === "no") {
    return ["assignee", "label"].flatMap((field) =>
      matches(field) ? [{ insert: `${key}:${field} `, label: `no:${field}` }] : [],
    );
  }

  return [];
}
