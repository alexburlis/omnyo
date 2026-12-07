import { ProfileWebViewScreen } from "@/screens/webview";
import { useNativeShellTab } from "@/screens/shell/ShellTabs";

export default function InboxTabRoute() {
  const tab = useNativeShellTab("inbox");

  return <ProfileWebViewScreen tab={tab} />;
}
