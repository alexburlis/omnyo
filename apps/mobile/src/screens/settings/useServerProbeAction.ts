import { iosHaptic } from "@/lib/haptics";
import { useNavigation, useRouter } from "expo-router";
import { useState } from "react";
import { useProfiles } from "@/app-shell";
import { describeError } from "@/lib/describe-error";
import {
  PROFILE_LABEL_MAX_LENGTH,
  probeServer,
  type DirectUrlValidation,
} from "@/lib/profiles";
import { toast } from "@/ui";
import { dismissToShell } from "../shell/dismiss-to-shell";
import { rawPathHref, webViewShellHref } from "../shell/hrefs";

export type ServerProbeSubmitState =
  | { phase: "idle" }
  | { phase: "probing" }
  | { phase: "failed"; message: string }
  | { phase: "saving" };

export function defaultServerLabel(serverUrl: string): string {
  try {
    return new URL(serverUrl).host;
  } catch {
    return serverUrl;
  }
}

export function useServerProbeAction() {
  const router = useRouter();
  const navigation = useNavigation();
  const { addProfile, setActiveProfile } = useProfiles();

  const [submit, setSubmit] = useState<ServerProbeSubmitState>({
    phase: "idle",
  });

  const resetFailure = () => {
    if (submit.phase === "failed") setSubmit({ phase: "idle" });
  };

  const submitServer = async (options: {
    validation: DirectUrlValidation;
    label: string;
    next?: string;
  }) => {
    const { validation, label, next } = options;

    if (!validation.ok) {
      iosHaptic("error");
      setSubmit({ phase: "failed", message: validation.message });

      return;
    }

    const { serverUrl } = validation;
    setSubmit({ phase: "probing" });
    const probe = await probeServer(serverUrl, fetch);

    if (!probe.ok) {
      iosHaptic("error");

      const where =
        probe.stage === "health"
          ? "Could not reach the server"
          : "Reached the server, but it does not look like Omnyo";

      setSubmit({ phase: "failed", message: `${where}: ${probe.error}` });

      return;
    }

    setSubmit({ phase: "saving" });

    try {
      const trimmedLabel = label.trim();

      const profile = await addProfile({
        mode: "direct",
        serverUrl,
        label: (trimmedLabel || defaultServerLabel(serverUrl)).slice(
          0,
          PROFILE_LABEL_MAX_LENGTH,
        ),
      });

      await setActiveProfile(profile.id);
      iosHaptic("success");
      toast.success(`Added ${profile.label}`, {
        description: probe.advertisedServerUrl
          ? `Server reports ${probe.advertisedServerUrl}; keeping ${serverUrl}.`
          : undefined,
      });
      dismissToShell(
        router,
        navigation,
        next?.startsWith("/") ? rawPathHref(next) : webViewShellHref(),
      );
    } catch (error) {
      iosHaptic("error");
      setSubmit({ phase: "failed", message: describeError(error) });
    }
  };

  return { submit, resetFailure, submitServer };
}
