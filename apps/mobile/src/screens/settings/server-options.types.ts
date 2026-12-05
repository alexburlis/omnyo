import type { ComponentProps } from "react";
import type { ActionSheet, ActionSheetAction, GroupedRowProps } from "@/ui";

export interface ServerOptionsButtonProps {
  label: string;
  actions: readonly ActionSheetAction[];
  onPress(): void;
  testID?: string;
}

export type ServerOptionsRowProps = GroupedRowProps & {
  actions: readonly ActionSheetAction[];
};

export type ServerOptionsSheetProps = ComponentProps<typeof ActionSheet>;
