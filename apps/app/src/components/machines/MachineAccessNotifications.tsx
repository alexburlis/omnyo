import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { appToast } from "@/components/ui/app-toast";
import { useMachineAccess } from "@/hooks/cache-owners/machine-access-cache-owner";

export function MachineAccessNotifications({ ownerId }: { ownerId: string }) {
  const query = useMachineAccess(ownerId, "pending");
  const navigate = useNavigate();
  const count = query.isSuccess ? query.data.requests.length : 0;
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
        onClick: () => void navigate("/settings/machines"),
      },
    });

    return () => appToast.dismiss(id);
  }, [count, navigate]);

  return null;
}
