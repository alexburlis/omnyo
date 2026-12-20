import { Link } from "react-router-dom";
import { AccountContextMenu } from "@/components/layout/AccountContextMenu";
import {
  AccountAvatar,
  useAccountConnection,
} from "@/components/layout/AccountAvatar";

export function SettingsAccountHeader() {
  const { data, label } = useAccountConnection();

  return (
    <AccountContextMenu mode="settings-header">
      <Link
        to="/settings/team"
        className="flex items-center gap-3 rounded-row p-3 hover:bg-state-hover focus-visible:bg-state-active focus-visible:outline-none"
        data-testid="settings-account-header"
      >
        <AccountAvatar size="header" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium">
            {data.displayName}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {label}
          </span>
        </span>
      </Link>
    </AccountContextMenu>
  );
}
