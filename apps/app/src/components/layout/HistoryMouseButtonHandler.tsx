import { useEffect } from "react";
import type { KeyboardCommandId } from "@omnyo/domain";
import { useAppCommandRunner } from "@/components/commands/AppCommandProvider";

const MOUSE_BUTTON_COMMANDS: ReadonlyMap<number, KeyboardCommandId> = new Map([
  [3, "history.back"],
  [4, "history.forward"],
]);

const MOUSE_BUTTON_EVENTS = ["mousedown", "mouseup", "auxclick"] as const;

/**
 * The mouse's Back and Forward side buttons run the same history commands as
 * Cmd+[ and Cmd+], under the same rules. Every phase of those buttons is
 * claimed so a browser's own history default cannot also take a step.
 */
export function HistoryMouseButtonHandler() {
  const runner = useAppCommandRunner();

  useEffect(() => {
    const handleButton = (event: MouseEvent) => {
      const command = MOUSE_BUTTON_COMMANDS.get(event.button);

      if (command === undefined) return;
      event.preventDefault();

      if (event.type === "mouseup") {
        runner.runOutsideKeyboard(command, event.target);
      }
    };

    for (const type of MOUSE_BUTTON_EVENTS) {
      window.addEventListener(type, handleButton, true);
    }

    return () => {
      for (const type of MOUSE_BUTTON_EVENTS) {
        window.removeEventListener(type, handleButton, true);
      }
    };
  }, [runner]);

  return null;
}
