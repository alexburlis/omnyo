import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
import {
  applyProviderAvailabilityChange,
  beginProviderAvailabilityCacheTransaction,
  rollbackProviderAvailabilityCacheTransaction,
} from "../cache-owners/system-cache-effects";

export function useSetProviderEnabled() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: { errorMessage: "Could not change provider availability." },
    mutationFn: (args: { providerId: string; enabled: boolean }) =>
      sdk.providers.setEnabled(args),
    onMutate: (args) =>
      beginProviderAvailabilityCacheTransaction({
        queryClient,
        ...args,
      }),
    onError: (_error, _args, transaction) => {
      rollbackProviderAvailabilityCacheTransaction({
        queryClient,
        transaction,
      });
    },
    onSuccess: (catalog) =>
      applyProviderAvailabilityChange({ queryClient, catalog }),
  });
}
