import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { AppToasterView } from "@/components/AppToasterView";
import {
  appToast,
  type AppToastOptions,
  type AppToastTone,
} from "@/components/ui/app-toast";
import { whenToasterSettled } from "@/components/ui/app-toast-runtime";
import { PreferredThemeOverride } from "@/hooks/useTheme";

export type NotificationDemo =
  | AppToastTone
  | "burst"
  | "stack"
  | "needs"
  | "clear";

type NotificationsProps = {
  demo: NotificationDemo;
  replay: number;
  duration: number;
  standalone?: boolean;
};

export function Notifications({
  demo,
  replay,
  duration,
  standalone = false,
}: NotificationsProps) {
  const timedIds = useRef(new Set<string | number>());
  const lifetime = useRef(duration);

  useEffect(() => {
    lifetime.current = duration === 0 ? Infinity : duration;

    for (const entry of toast.getToasts()) {
      if ("dismiss" in entry || !timedIds.current.has(entry.id)) continue;
      toast.message(entry.title, { id: entry.id, duration: lifetime.current });
    }
  }, [duration]);

  useEffect(() => {
    if (demo === "clear") return;
    const timed = timedIds.current;
    let question: string | number | undefined;
    let active = true;

    function show(
      tone: AppToastTone,
      title: string,
      options?: AppToastOptions,
    ) {
      if (!active) return;
      timed.add(
        appToast[tone](title, { ...options, duration: lifetime.current }),
      );
    }

    function answer(choice: string) {
      if (!active || question === undefined) return;
      appToast.dismiss(question);
      question = undefined;
      show("success", "Preview answer", { description: choice });
    }

    void whenToasterSettled().then(() => {
      if (!active) return;

      if (demo === "message" || demo === "needs")
        show("message", "Preview ready", {
          description: "Atlas · Map search shortcuts",
        });

      if (demo === "needs")
        question = appToast.warning("Needs you · Weekend timetable", {
          description: "Include Sunday night buses too?",
          persistent: true,
          dismissible: false,
          action: {
            label: "Include buses",
            onClick: () => answer("Include Sunday night buses"),
          },
          cancel: {
            label: "Trains only",
            onClick: () => answer("Trains only"),
          },
        });

      if (demo === "burst") {
        show(
          "success",
          "Imported the regional timetable for Basel SBB, Strasbourg and München Hauptbahnhof",
          {
            description: "18 station reports · 3 connections still need review",
          },
        );
        show("warning", "Two trains now leave from different platforms", {
          description:
            "Your saved connections still show the previous timetable. Check the transfer at Frankfurt Flughafen before you leave.",
        });
        show("error", "Couldn’t refresh the offline station directory", {
          description:
            "The connection dropped while downloading Strasbourg-Central-Kehl-border-crossing-platform-accessibility.json.",
          action: {
            label: "Retry download",
            onClick: () => show("success", "Station directory updated"),
          },
        });
      }

      if (demo === "loading") show("loading", "Building Atlas preview…");

      if (demo === "warning" || demo === "stack")
        show("warning", "Preview is offline", {
          description: "Showing the last build of Atlas.",
        });

      if (demo === "success" || demo === "stack")
        show("success", "Chat archived", {
          description: "Station icons",
          undo: () => show("success", "Chat restored"),
        });

      if (demo === "error" || demo === "stack")
        show("error", "Couldn’t save draft", {
          action: {
            label: "Retry",
            onClick: () => show("success", "Draft saved"),
          },
        });
    });

    return () => {
      active = false;

      if (question !== undefined) appToast.dismiss(question);

      for (const id of timed) appToast.dismiss(id);
      timed.clear();
    };
  }, [demo, replay]);

  return standalone ? (
    <PreferredThemeOverride value="dark">
      <AppToasterView />
    </PreferredThemeOverride>
  ) : null;
}
