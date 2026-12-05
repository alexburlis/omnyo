import { Image } from "expo-image";
import type { ComponentType } from "react";
import { Platform } from "react-native";
import { useTheme } from "@/theme/ThemeProvider";
import type { IconProps } from "./HugeIcon";
import {
  SF_SYMBOL_MAP,
  SF_SYMBOL_WEIGHT,
  SF_SYMBOL_WEIGHTS,
  sfSymbolFor,
} from "./sf-symbol-map";
import type { IconName } from "./icon-map";

const ICON_SIZE_DEFAULT = 20;

const IOS_MAJOR = Number.parseInt(String(Platform.Version), 10);

export function isIconName(value: unknown): value is IconName {
  return typeof value === "string" && Object.hasOwn(SF_SYMBOL_MAP, value);
}

export type { IconName };

export function Icon({
  name,
  size = ICON_SIZE_DEFAULT,
  color,
  strokeWidth,
  weight = SF_SYMBOL_WEIGHT,
  symbol: symbolOverride,
  effect,
  style,
  accessibilityLabel,
}: IconProps) {
  const { tokens } = useTheme();
  const symbol = symbolOverride ?? sfSymbolFor(name, IOS_MAJOR);

  if (symbol === undefined) {
    const fallbackModule = require("./HugeIcon") as {
      HugeIcon: ComponentType<IconProps>;
    };

    const FallbackHugeIcon = fallbackModule.HugeIcon;

    return (
      <FallbackHugeIcon
        name={name}
        size={size}
        color={color}
        strokeWidth={strokeWidth}
        style={style}
        accessibilityLabel={accessibilityLabel}
      />
    );
  }

  return (
    <Image
      source={`sf:${symbol}`}
      tintColor={color ?? tokens.foreground}
      contentFit="contain"
      sfEffect={effect}
      style={[
        {
          width: size,
          height: size,
          fontSize: size,
          fontWeight: SF_SYMBOL_WEIGHTS[weight],
        },
        style,
      ]}
      accessible={accessibilityLabel !== undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityElementsHidden={accessibilityLabel === undefined}
      importantForAccessibility={
        accessibilityLabel === undefined ? "no-hide-descendants" : "auto"
      }
    />
  );
}
