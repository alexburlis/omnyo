import { useNavigation, useRouter } from "expo-router";
import { useState, type ReactNode } from "react";
import { Alert, Linking, type AccessibilityActionEvent } from "react-native";
import { useProfiles } from "@/app-shell";
import { connectDashboardUrl } from "@/data/connect";
import { describeError } from "@/lib/describe-error";
import { haptic, iosHaptic } from "@/lib/haptics";
import { PROFILE_LABEL_MAX_LENGTH, type ServerProfile } from "@/lib/profiles";
import {
  confirmDestructive,
  toast,
  useSheet,
  type ActionSheetAction,
  type GroupedRowProps,
} from "@/ui";
import { ServerOptionsSheet } from "./ServerOptions";
import { dismissToShell } from "../shell/dismiss-to-shell";
import { connectEnrollHref, webViewShellHref } from "../shell/hrefs";

const IS_IOS = process.env.EXPO_OS === "ios";

const inFlightRemovals = new Set<string>();

type ServerRowActions = Pick<
  GroupedRowProps,
  "onLongPress" | "accessibilityActions" | "onAccessibilityAction"
>;

export interface ServerActions {
  switchTo(profile: ServerProfile): void;
  openOptions(profile: ServerProfile): void;
  isPending(profileId: string): boolean;
  rowActions(profile: ServerProfile): ServerRowActions;
  actionsFor(profile: ServerProfile): ActionSheetAction[];
  sheet: ReactNode;
}

function removalMessage(profile: ServerProfile): string {
  return profile.mode === "connect"
    ? `This phone forgets ${profile.label}. Other servers on the same Omnyo connect account stay signed in. To revoke this phone, open omnyo.link → Machines.`
    : `This phone forgets ${profile.label} and signs out of bot reviews.`;
}

function openDashboard(profile: ServerProfile): void {
  Linking.openURL(connectDashboardUrl(profile.serverUrl)).catch(
    (error: unknown) => {
      toast.error("Could not open the dashboard", {
        description: describeError(error),
      });
    },
  );
}

export function useServerActions(): ServerActions {
  const router = useRouter();
  const navigation = useNavigation();

  const { activeProfile, setActiveProfile, updateProfile, removeProfile } =
    useProfiles();

  const menu = useSheet();
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);
  const [target, setTarget] = useState<ServerProfile | null>(null);
  const [pendingIds, setPendingIds] = useState<readonly string[]>([]);

  const isPending = (profileId: string): boolean =>
    pendingIds.includes(profileId);

  const runServerAction = <T,>(
    work: Promise<T>,
    options: {
      errorTitle: string;
      onSuccess: (value: T) => void;
    },
  ) => {
    work.then(options.onSuccess, (error: unknown) => {
      iosHaptic("error");
      toast.error(options.errorTitle, {
        description: describeError(error),
      });
    });
  };

  const switchTo = (profile: ServerProfile) => {
    if (profile.id === activeProfile?.id || isPending(profile.id)) return;
    runServerAction(setActiveProfile(profile.id), {
      errorTitle: "Could not switch server",
      onSuccess: () => {
        iosHaptic("selection");
        dismissToShell(router, navigation, webViewShellHref());
        toast.success(`Switched to ${profile.label}`);
      },
    });
  };

  const remove = (profile: ServerProfile) => {
    if (inFlightRemovals.has(profile.id)) return;
    inFlightRemovals.add(profile.id);
    setPendingIds((current) =>
      current.includes(profile.id) ? current : [...current, profile.id],
    );
    runServerAction(
      removeProfile(profile.id).finally(() => {
        inFlightRemovals.delete(profile.id);
        setPendingIds((current) => current.filter((id) => id !== profile.id));
      }),
      {
        errorTitle: "Could not remove server",
        onSuccess: (removal) => {
          if (removal.sessionCleared) {
            iosHaptic("success");
            toast.success(`Removed ${profile.label}`);

            return;
          }

          iosHaptic("error");
          toast.error("Could not clear the saved sign-in", {
            description: `${profile.label} was removed from this phone. ${describeError(removal.error)}`,
          });
        },
      },
    );
  };

  const confirmRemove = (profile: ServerProfile) =>
    confirmDestructive({
      title: `Remove ${profile.label}?`,
      message: removalMessage(profile),
      actionLabel: "Remove",
      secondaryAction:
        profile.mode === "connect"
          ? { label: "Open dashboard", onPress: () => openDashboard(profile) }
          : undefined,
      onConfirm: () => remove(profile),
    });

  const requestRemoval = (profile: ServerProfile) => {
    if (IS_IOS) {
      confirmRemove(profile);

      return;
    }

    setTarget(profile);
    setConfirmingRemoval(true);
    menu.present();
  };

  const saveLabel = (profile: ServerProfile, value: string) => {
    const label = value.trim().slice(0, PROFILE_LABEL_MAX_LENGTH);

    if (label.length === 0) {
      iosHaptic("error");
      toast.error("Could not rename server", {
        description: "Enter a name for the server.",
      });

      return;
    }

    if (label === profile.label) return;
    runServerAction(updateProfile(profile.id, { label }), {
      errorTitle: "Could not rename server",
      onSuccess: () => {
        iosHaptic("success");
        toast.success(`Renamed to ${label}`);
      },
    });
  };

  const rename = (profile: ServerProfile) => {
    if (process.env.EXPO_OS !== "ios") return;
    Alert.prompt(
      "Rename server",
      undefined,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Save",
          onPress: (value?: string) => saveLabel(profile, value ?? ""),
        },
      ],
      "plain-text",
      profile.label,
    );
  };

  const actionsFor = (profile: ServerProfile): ActionSheetAction[] => {
    const pending = isPending(profile.id);

    return [
      ...(IS_IOS || profile.id !== activeProfile?.id
        ? [
            {
              key: "activate",
              label: "Use this server",
              icon: "Check" as const,
              disabled: pending || profile.id === activeProfile?.id,
              onPress: () => switchTo(profile),
            },
          ]
        : []),
      ...(IS_IOS
        ? [
            {
              key: "rename",
              label: "Rename",
              icon: "Pencil" as const,
              disabled: pending,
              onPress: () => rename(profile),
            },
          ]
        : []),
      ...(profile.mode === "connect"
        ? [
            {
              key: "reauth",
              label: "Sign in again",
              icon: "Lock" as const,
              disabled: pending,
              onPress: () => {
                router.push(connectEnrollHref({ profileId: profile.id }));
              },
            },
          ]
        : []),
      {
        key: "remove",
        label: pending ? "Removing…" : "Remove",
        icon: "Trash2",
        destructive: true,
        disabled: pending,
        dismissOnPress: IS_IOS,
        onPress: () => {
          if (IS_IOS) confirmRemove(profile);
          else setConfirmingRemoval(true);
        },
      },
    ];
  };

  const removalActions = (profile: ServerProfile): ActionSheetAction[] => {
    const pending = isPending(profile.id);

    return [
      {
        key: "confirm-remove",
        label: pending ? "Removing…" : "Remove server",
        icon: "Trash2",
        destructive: true,
        disabled: pending,
        onPress: () => remove(profile),
      },
      ...(profile.mode === "connect"
        ? [
            {
              key: "open-dashboard",
              label: "Open dashboard",
              onPress: () => openDashboard(profile),
            },
          ]
        : []),
    ];
  };

  const openOptions = (profile: ServerProfile) => {
    setTarget(profile);
    menu.present();
  };

  const rowActions = (profile: ServerProfile): ServerRowActions => {
    const actions = actionsFor(profile).filter(
      (action) => action.key !== "activate" && !action.disabled,
    );

    return {
      ...(IS_IOS
        ? {}
        : {
            onLongPress: () => {
              haptic("impact-heavy");
              openOptions(profile);
            },
          }),
      accessibilityActions: actions.map((action) => ({
        name: action.key,
        label: action.label,
      })),
      onAccessibilityAction: (event: AccessibilityActionEvent) => {
        const name = event.nativeEvent.actionName;

        if (name === "remove") {
          requestRemoval(profile);

          return;
        }

        actions.find((action) => action.key === name)?.onPress();
      },
    };
  };

  const sheet = (
    <ServerOptionsSheet
      controller={menu}
      cancelLabel={IS_IOS || confirmingRemoval ? "Cancel" : null}
      status={
        !IS_IOS && !confirmingRemoval && target?.id === activeProfile?.id
          ? "Current"
          : undefined
      }
      presentation={confirmingRemoval ? "prompt" : "menu"}
      title={confirmingRemoval ? `Remove ${target?.label}?` : target?.label}
      message={
        target === null
          ? undefined
          : confirmingRemoval
            ? removalMessage(target)
            : target.serverUrl
      }
      actions={
        target === null
          ? []
          : confirmingRemoval
            ? removalActions(target)
            : actionsFor(target)
      }
      onDismiss={() => setConfirmingRemoval(false)}
    />
  );

  return { switchTo, openOptions, isPending, rowActions, actionsFor, sheet };
}
