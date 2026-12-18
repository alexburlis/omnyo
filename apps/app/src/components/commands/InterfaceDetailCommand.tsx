import { useLayoutEffect } from "react";
import { useAtom } from "jotai";
import { interfaceDetailAtom } from "@/lib/interface-detail";
import {
  useAppCommandHandler,
  useDesktopMenuTitle,
} from "./AppCommandProvider";

export function InterfaceDetailCommand() {
  const [detail, setDetail] = useAtom(interfaceDetailAtom);
  const minimalist = detail === "minimalist";
  useDesktopMenuTitle(
    "interfaceDetail.toggle",
    minimalist ? "Switch to Detailed UI" : "Switch to Minimalist UI",
  );
  useAppCommandHandler("interfaceDetail.toggle", () => {
    setDetail(minimalist ? "detailed" : "minimalist");

    return true;
  });

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.interfaceDetail = detail;

    return () => {
      delete root.dataset.interfaceDetail;
    };
  }, [detail]);

  return null;
}
