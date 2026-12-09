import { ProfileWebViewScreen } from "@/screens/webview";
import { useNativeShellTab } from "@/screens/shell/ShellTabs";

export default function TeamTabRoute() {
  const tab = useNativeShellTab("team");

  return <ProfileWebViewScreen tab={tab} />;
}
