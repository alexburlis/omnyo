import { createContext } from "react";

export const FrameSelectionBoard = createContext<string | undefined>(undefined);

type SelectionListener = (value: string | null) => void;

const values = new Map<string, Map<string, string>>();

const listeners = new Map<string, Set<SelectionListener>>();

export function subscribeFrameSelection(
  board: string,
  channel: string,
  listener: SelectionListener,
): () => void {
  const key = `${board}\0${channel}`;
  const subscribers = listeners.get(key) ?? new Set<SelectionListener>();
  listeners.set(key, subscribers);
  subscribers.add(listener);
  listener(values.get(board)?.get(channel) ?? null);

  return () => {
    subscribers.delete(listener);

    if (subscribers.size === 0) listeners.delete(key);
  };
}

export function setFrameSelection(board: string, channel: string, value: string | null): void {
  const selections = values.get(board) ?? new Map<string, string>();
  const previous = selections.get(channel) ?? null;

  if (previous === value) return;

  if (previous === null && selections.size >= 32) return;

  if (value === null) selections.delete(channel);
  else selections.set(channel, value);

  values.delete(board);

  if (selections.size > 0) values.set(board, selections);

  if (values.size > 64) {
    const oldest = values.keys().next().value;

    if (oldest !== undefined) values.delete(oldest);
  }

  for (const listener of listeners.get(`${board}\0${channel}`) ?? []) listener(value);
}
