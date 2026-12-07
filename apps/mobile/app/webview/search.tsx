import { ProfileWebViewScreen } from "@/screens/webview";
import { useNativeShellTab } from "@/screens/shell/ShellTabs";

export default function SearchTabRoute() {
  const tab = useNativeShellTab("search");

  return <ProfileWebViewScreen tab={tab} />;
}
