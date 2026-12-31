import { useLayoutEffect } from "react";
import { useAtom } from "jotai";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import {
  interfaceDetailAtom,
  pendingPresetAtom,
  useInterfaceOption,
} from "@/lib/interface-detail";
import {
  useAppCommandHandler,
  useDesktopMenuTitle,
} from "./AppCommandProvider";

export function InterfaceDetailCommand() {
  const [detail, setDetail] = useAtom(interfaceDetailAtom);
  const [pending, request] = useAtom(pendingPresetAtom);
  const chatAge = useInterfaceOption("chatAge");
  const chatContext = useInterfaceOption("chatContext");
  const chatStep = useInterfaceOption("chatStep");
  const gitNumber = useInterfaceOption("gitNumber");
  const workingTime = useInterfaceOption("workingTime");
  const changes = useInterfaceOption("changes");
  const gitStatus = useInterfaceOption("gitStatus");
  const minimalist = detail === "minimalist";
  useDesktopMenuTitle(
    "interfaceDetail.toggle",
    minimalist ? "Switch to Detailed UI" : "Switch to Minimalist UI",
  );
  useAppCommandHandler("interfaceDetail.toggle", () => {
    request(minimalist ? "detailed" : "minimalist");

    return true;
  });

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.interfaceDetail = detail;
    root.dataset.chatAge = String(chatAge);
    root.dataset.chatContext = String(chatContext);
    root.dataset.chatStep = String(chatStep);
    root.dataset.gitNumber = String(gitNumber);
    root.dataset.workingTime = String(workingTime);
    root.dataset.gitChanges = String(changes);
    root.dataset.gitStatus = String(gitStatus);

    return () => {
      delete root.dataset.interfaceDetail;
      delete root.dataset.chatAge;
      delete root.dataset.chatContext;
      delete root.dataset.chatStep;
      delete root.dataset.gitNumber;
      delete root.dataset.gitStatus;
      delete root.dataset.gitChanges;
      delete root.dataset.workingTime;
    };
  }, [
    detail,
    chatAge,
    chatContext,
    chatStep,
    gitNumber,
    gitStatus,
    changes,
    workingTime,
  ]);

  if (!pending) return null;
  const title = pending === "minimalist" ? "Minimalist" : "Detailed";

  return (
    <ConfirmDeleteDialog
      open
      onOpenChange={(open) => {
        if (!open) request(null);
      }}
    >
      <ConfirmDeleteDialogContent
        title={`Apply the ${title} preset?`}
        description="This replaces your custom sidebar, workspace, composer and timeline details. Your theme, pinned apps and app order stay the same."
        confirmLabel={`Apply ${title}`}
        intent="deliberate"
        pending={false}
        onCancel={() => request(null)}
        onConfirm={() => {
          setDetail(pending);
          request(null);
        }}
      />
    </ConfirmDeleteDialog>
  );
}
