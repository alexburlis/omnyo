import type { TypeaheadCommandConfig } from "./useComposerTypeaheadMenu";

export const INERT_TYPEAHEAD_COMMAND_CONFIG: TypeaheadCommandConfig = {
  triggers: [],
  suggestions: [],
  isLoading: false,
  isError: false,
  hasMore: false,
  isLoadingMore: false,
  loadMore: () => {},
  onQueryChange: () => {},
};
