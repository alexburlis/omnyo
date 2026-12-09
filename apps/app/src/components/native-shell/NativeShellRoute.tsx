import { Navigate, Route, Routes } from "react-router-dom";
import { APP_ROOT_ROUTE_PATH } from "@/lib/route-paths";
import { NativeShellAppsPage } from "./NativeShellAppsPage";
import { NativeShellChatsPage } from "./NativeShellChatsPage";
import { NativeShellInboxPage } from "./NativeShellInboxPage";
import { NativeShellSearchPage } from "./NativeShellSearchPage";

/**
 * Full-screen pages for the iPhone shell's native tabs. Team Chat's tab opens
 * the plugin's own page, so it has no route here.
 */
export default function NativeShellRoute() {
  return (
    <Routes>
      <Route path="chats" element={<NativeShellChatsPage />} />
      <Route path="inbox" element={<NativeShellInboxPage />} />
      <Route path="apps" element={<NativeShellAppsPage />} />
      <Route path="search" element={<NativeShellSearchPage />} />
      <Route path="*" element={<Navigate to={APP_ROOT_ROUTE_PATH} replace />} />
    </Routes>
  );
}
