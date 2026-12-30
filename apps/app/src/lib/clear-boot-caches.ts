import { resetPluginPageSession } from "./plugin-session";
import { clearCachedEnvironmentProviderLists } from "./environment-provider-list-cache";
import { clearCachedModelCatalogs } from "./model-catalog-cache";
import { clearCachedProviderLists } from "./provider-list-cache";
import { clearCachedSidebarBootstrap } from "./sidebar-bootstrap-cache";
import { clearCachedThreadExecutionOptions } from "./thread-execution-options-cache";

export function clearLastKnownCaches(): void {
  resetPluginPageSession();
  clearCachedSidebarBootstrap();
  clearCachedProviderLists();
  clearCachedModelCatalogs();
  clearCachedEnvironmentProviderLists();
  clearCachedThreadExecutionOptions();
}
