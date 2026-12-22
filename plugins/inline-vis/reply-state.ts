import type {
  ComposerDraftSnapshot,
  PluginMessageDirectiveMessage,
} from "@omnyo/plugin-sdk/app";
import { z } from "zod";
import {
  defaults,
  validValues,
  type ReplySpec,
  type Values,
} from "./reply-spec";

const storageKey = "omnyo.inline-vis.replies.v1";

const valuesSchema = z.record(
  z.string(),
  z.union([z.number(), z.string().max(100), z.boolean()]),
);

const entrySchema = z.tuple([
  z.string(),
  z.object({ values: valuesSchema, captured: valuesSchema.nullable() }),
]);

export type Selection = { values: Values; captured: Values | null };

export function replyKey(
  message: PluginMessageDirectiveMessage,
  index: number,
  spec: ReplySpec,
) {
  return JSON.stringify([
    message.projectId,
    message.threadId,
    message.id,
    index,
    spec.id,
  ]);
}

export function startValues(spec: ReplySpec) {
  return { ...defaults(spec), ...spec.values };
}

function history() {
  const raw = window.localStorage.getItem(storageKey);

  const parsed = z
    .array(entrySchema)
    .max(64)
    .parse(raw === null ? [] : JSON.parse(raw));

  return new Map(parsed);
}

export function restore(key: string, spec: ReplySpec) {
  const initial: Selection = { values: startValues(spec), captured: null };

  try {
    const saved = history().get(key);

    if (!saved) return { selection: initial, warning: "" };

    const valid = (values: Values) =>
      Object.keys(values).length === spec.controls.length &&
      validValues(spec, values);

    if (!valid(saved.values) || (saved.captured && !valid(saved.captured)))
      return {
        selection: initial,
        warning: "Saved choices no longer match. Showing the starting values.",
      };

    return { selection: saved, warning: "" };
  } catch {
    return {
      selection: initial,
      warning: "Could not load saved choices. Showing the starting values.",
    };
  }
}

export function remember(key: string, selection: Selection) {
  try {
    const entries = history();
    entries.delete(key);
    entries.set(key, selection);
    window.localStorage.setItem(
      storageKey,
      JSON.stringify([...entries].slice(-64)),
    );

    return "";
  } catch {
    return "Could not save these choices on this device.";
  }
}

export function snapshot(spec: ReplySpec, values: Values, source: string) {
  const ordered = Object.fromEntries(
    spec.controls.map((c) => [c.id, values[c.id]]),
  );

  return (
    "Omnyo selection " +
    JSON.stringify({ id: spec.id, source, values: ordered })
  );
}

export function hasSelection(text: string, line: string) {
  return text.split("\n").includes(line);
}

export function writeSelection(
  draft: ComposerDraftSnapshot,
  line: string,
  previous: string | null,
): ComposerDraftSnapshot {
  const { text, mentions } = draft;

  if (hasSelection(text, line)) return draft;

  if (!previous || !hasSelection(text, previous))
    return {
      ...draft,
      text: text + (text && !text.endsWith("\n") ? "\n" : "") + line,
    };
  const from = text.indexOf(previous);
  const to = from + previous.length;

  if (
    from !== text.lastIndexOf(previous) ||
    mentions.some((m) => m.from < to && m.to > from)
  )
    throw Error(
      "The earlier selection is ambiguous. Remove it from the draft first.",
    );
  const delta = line.length - previous.length;

  return {
    ...draft,
    text: text.slice(0, from) + line + text.slice(to),
    mentions: mentions.map((m) =>
      m.from >= to ? { ...m, from: m.from + delta, to: m.to + delta } : m,
    ),
  };
}
