import {
  NativePresentationProvider,
  type NativePresentation,
} from "@omnyo/shared-ui/native-presentation-context";
import type { ReactNode } from "react";
import {
  getNativeShell,
  shellConfirm,
  shellHaptic,
  shellPrompt,
} from "./native-shell";

const hapticsOnly: NativePresentation = { haptic: shellHaptic };

const confirmAndPrompt: NativePresentation = {
  ...hapticsOnly,
  confirm: shellConfirm,
  prompt: shellPrompt,
};

export function NativeShellPresentation({ children }: { children: ReactNode }) {
  const shell = getNativeShell();

  const value =
    shell?.handshake.platform === "ios" && shell.has("confirm-prompt")
      ? confirmAndPrompt
      : hapticsOnly;

  return (
    <NativePresentationProvider value={value}>
      {children}
    </NativePresentationProvider>
  );
}
