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

export type NotificationDemo = AppToastTone | "stack" | "clear";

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
  const ids = useRef(new Set<string | number>());
  const lifetime = useRef(duration);

  useEffect(() => {
    lifetime.current = duration === 0 ? Infinity : duration;

    for (const entry of toast.getToasts()) {
      if ("dismiss" in entry || !ids.current.has(entry.id)) continue;
      toast.message(entry.title, { id: entry.id, duration: lifetime.current });
    }
  }, [duration]);

  useEffect(() => {
    if (demo === "clear") return;
    const owned = ids.current;
    let active = true;

    function show(
      tone: AppToastTone,
      title: string,
      options?: AppToastOptions,
    ) {
      if (!active) return;
      owned.add(
        appToast[tone](title, { ...options, duration: lifetime.current }),
      );
    }

    void whenToasterSettled().then(() => {
      if (demo === "message")
        show("message", "Preview ready", {
          description: "Atlas · Map search shortcuts",
        });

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

      for (const id of owned) appToast.dismiss(id);
      owned.clear();
    };
  }, [demo, replay]);

  return standalone ? (
    <PreferredThemeOverride value="dark">
      <AppToasterView />
    </PreferredThemeOverride>
  ) : null;
}
