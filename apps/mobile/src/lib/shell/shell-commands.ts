import type { ShellTabId } from "./shell-tabs";

export type ShellCommand =
  | { kind: "reload" }
  | { kind: "clear-website-data" }
  | { kind: "show-tab-root"; tab: ShellTabId };

type ShellCommandListener = (command: ShellCommand) => void;

const listeners = new Set<ShellCommandListener>();

export function subscribeToShellCommands(
  listener: ShellCommandListener,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function sendShellCommand(command: ShellCommand): boolean {
  if (listeners.size === 0) return false;

  for (const listener of listeners) listener(command);

  return true;
}

const sharedCommandWork = new WeakMap<ShellCommand, Promise<void>>();

/**
 * Every mounted WebView (one per native tab) receives the same command object.
 * Work that belongs to the app rather than to one page, such as clearing
 * cookies and renewing the session, runs once per command; later listeners
 * await the first listener's promise.
 */
export function runShellCommandOnce(
  command: ShellCommand,
  work: () => Promise<void>,
): Promise<void> {
  const existing = sharedCommandWork.get(command);

  if (existing !== undefined) return existing;

  const promise = work();
  sharedCommandWork.set(command, promise);

  return promise;
}
