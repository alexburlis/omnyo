import type { ReactNode } from "react";
import { NativeMenuBridgeContext } from "@omnyo/shared-ui/context-menu";

export function NativeDesktopContextMenuProvider({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <NativeMenuBridgeContext.Provider value={null}>
      {children}
    </NativeMenuBridgeContext.Provider>
  );
}
