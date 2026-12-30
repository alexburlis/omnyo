import { createRoot } from "react-dom/client";
import { LocalAuthUnlockOverlay } from "./components/LocalAuthUnlockOverlay";

export function showBrowserUnlock() {
  const root = document.getElementById("root");

  if (root) createRoot(root).render(<LocalAuthUnlockOverlay />);
}
