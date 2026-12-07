import { ProfileWebViewScreen } from "@/screens/webview";
import { useNativeShellTab } from "@/screens/shell/ShellTabs";

export default function AppsTabRoute() {
  const tab = useNativeShellTab("apps");

  return <ProfileWebViewScreen tab={tab} />;
}
