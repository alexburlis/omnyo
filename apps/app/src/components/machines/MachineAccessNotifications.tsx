import { useEffect } from "react";
import { useLocation, useMatch, useNavigate } from "react-router-dom";
import { getThreadRoutePath } from "@/lib/route-paths";
import { appToast } from "@/components/ui/app-toast";
import { useMachineAccess } from "@/hooks/cache-owners/machine-access-cache-owner";

export function MachineAccessNotifications({ ownerId }: { ownerId: string }) {
  const machines = useMatch("/settings/machines/*");
  const query = useMachineAccess(ownerId, machines ? "settings" : "pending");
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();

  const requests = query.isSuccess
    ? query.data.requests.filter(
        (entry) =>
          hash !== "#machine-access-" + entry.id ||
          pathname !== getThreadRoutePath(entry),
      )
    : [];

  const count = requests.length;

  const chat =
    !machines &&
    requests.find((entry) => entry.automationId === null && entry.threadId);

  const destination = chat
    ? getThreadRoutePath(chat) + "#machine-access-" + chat.id
    : "/settings/machines#pending-machine-requests";

  useEffect(() => {
    if (!count) return;

    const id = appToast.message("Machine access requested", {
      id: "machine-access",
      persistent: true,
      description:
        count === 1
          ? "One request needs your review."
          : count + " requests need your review.",
      action: {
        label: "Review",
        onClick: () => void navigate(destination),
      },
    });

    return () => appToast.dismiss(id);
  }, [count, destination, navigate]);

  return null;
}
