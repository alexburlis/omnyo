import { useEffect } from "react";
import {
  useAppCommandRunner,
  useAppCommandKeyDispatch,
  useAppCommandHandler,
  useDesktopEditMenuPublisher,
} from "@/components/commands/AppCommandProvider";
import { replayStep } from "@/lib/action-history-replay";
import { isEditableKeyboardTarget } from "@/lib/app-keybindings";
import { useActionHistory } from "./ActionHistoryProvider";

export function ActionHistoryCommandHandlers() {
  const history = useActionHistory();
  const publishEditMenu = useDesktopEditMenuPublisher();
  useEffect(() => {
    let lastSerialized = "";

    const publish = () => {
      const app =
        history.hasKeyboardPriority ||
        !isEditableKeyboardTarget(document.activeElement);

      const entryTitle = (direction: "undo" | "redo") => {
        const entry = history.peek(direction);
        const label = entry?.menuLabel ?? entry?.label;
        const title = `${direction === "undo" ? "Undo" : "Redo"}${label ? ` ${label}` : ""}`;

        return title.length > 60 ? `${title.slice(0, 59)}…` : title;
      };

      const next = {
        undo: {
          target: app ? ("app" as const) : ("text" as const),
          title: app ? entryTitle("undo") : "Undo",
          enabled: app ? history.canUndo : true,
        },
        redo: {
          target: app ? ("app" as const) : ("text" as const),
          title: app ? entryTitle("redo") : "Redo",
          enabled: app ? history.canRedo : true,
        },
      };

      const serialized = JSON.stringify(next);

      if (serialized === lastSerialized) return;
      lastSerialized = serialized;
      publishEditMenu?.(next);
    };

    const handleInput = (event: Event) => {
      if (isEditableKeyboardTarget(event.target)) history.yieldToTextEditing();
      publish();
    };

    const unsubscribe = history.subscribe(publish);
    window.addEventListener("focusin", publish);
    window.addEventListener("focusout", publish);
    window.addEventListener("input", handleInput, true);
    publish();

    return () => {
      unsubscribe();
      window.removeEventListener("focusin", publish);
      window.removeEventListener("focusout", publish);
      window.removeEventListener("input", handleInput, true);
    };
  }, [history, publishEditMenu]);
  const { getShortcutCommand } = useAppCommandRunner();
  const handleKeyboardEvent = useAppCommandKeyDispatch();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!history.hasKeyboardPriority) return;

      if (getShortcutCommand(event, ["edit.undo", "edit.redo"]) === null)
        return;

      if (handleKeyboardEvent(event, { allowEditableFocus: true })) {
        event.stopImmediatePropagation();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);

    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [getShortcutCommand, handleKeyboardEvent, history]);

  useAppCommandHandler(
    "edit.undo",
    () => {
      if (!history.canUndo) return false;
      void replayStep(history, "undo");

      return true;
    },
    0,
    true,
    () => history.canUndo,
  );
  useAppCommandHandler(
    "edit.redo",
    () => {
      if (!history.canRedo) return false;
      void replayStep(history, "redo");

      return true;
    },
    0,
    true,
    () => history.canRedo,
  );

  return null;
}
