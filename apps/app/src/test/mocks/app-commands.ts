import { vi } from "vitest";

export type MockCommandHandler = (invocation: {
  target: EventTarget | null;
}) => boolean;

export function createAppCommandMock({
  handlers,
  dispatch = vi.fn((_command: string, _target: EventTarget | null) => true),
  shortcut = null,
}: {
  handlers: Map<string, MockCommandHandler>;
  dispatch?: (command: string, target: EventTarget | null) => boolean;
  shortcut?: unknown;
}) {
  return {
    useDesktopMenuTitle: () => undefined,
    useDesktopEditMenuPublisher: () => undefined,
    useSuspendAppShortcuts: () => () => () => {},
    useAppCommandContext: () => undefined,
    useAppCommandHandler: (command: string, handler: MockCommandHandler) => {
      handlers.set(command, handler);
    },
    useIndexedAppCommandHandlers: (
      commands: readonly string[],
      handler: (
        index: number,
        invocation: { target: EventTarget | null },
      ) => boolean,
    ) => {
      commands.forEach((command, index) => {
        handlers.set(command, (invocation) => handler(index, invocation));
      });
    },
    useAppCommandRunner: () => ({
      buildAvailabilitySnapshot: () => ({ isAvailable: () => false }),
      dispatch,
      getShortcutCommand: () => shortcut,
      isCommandAvailable: () => false,
      runOutsideKeyboard: () => false,
    }),
    useAppCommandKeyDispatch: () => () => false,
    useAppCommandShortcut: () => shortcut,
    useIsAppCommandModifierHeld: () => false,
  };
}
