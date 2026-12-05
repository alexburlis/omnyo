import { Pressable } from "react-native";
import { useTheme } from "@/theme";
import { ActionSheet, GroupedRow, Icon } from "@/ui";
import type {
  ServerOptionsButtonProps,
  ServerOptionsRowProps,
  ServerOptionsSheetProps,
} from "./server-options.types";

export function ServerOptionsButton({
  label,
  onPress,
  testID,
}: ServerOptionsButtonProps) {
  const { tokens } = useTheme();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Options for ${label}`}
      onPress={onPress}
      testID={testID}
      className="-my-3 -mr-2 h-11 w-11 items-center justify-center rounded-full active:bg-state-active"
    >
      <Icon name="Info" size={22} color={tokens.mutedForeground} />
    </Pressable>
  );
}

export function ServerOptionsRow({
  actions: _actions,
  ...props
}: ServerOptionsRowProps) {
  return <GroupedRow {...props} />;
}

export function ServerOptionsSheet(props: ServerOptionsSheetProps) {
  return <ActionSheet {...props} />;
}
