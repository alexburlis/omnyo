import { ProfileWebViewScreen } from "@/screens/webview";
import { useNativeShellTab } from "@/screens/shell/ShellTabs";

export default function ChatsTabRoute() {
  const tab = useNativeShellTab("chats");

  return <ProfileWebViewScreen tab={tab} />;
}
