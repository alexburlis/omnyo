import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Environment } from "@omnyo/domain";
import type {
  EnvironmentActionResponse,
  UpdateEnvironmentRequest,
} from "@omnyo/server-contract";
import { sdk } from "@/lib/sdk";
import type { RequestEnvironmentActionMutationRequest } from "./mutation-request-types";
import {
  beginEnvironmentPullRequestActionTransaction,
  beginEnvironmentUpdateTransaction,
  completeEnvironmentPullRequestActionTransaction,
  completeEnvironmentUpdateTransaction,
  rollbackEnvironmentPullRequestActionTransaction,
  rollbackEnvironmentUpdateTransaction,
  type EnvironmentPullRequestActionTransaction,
  type EnvironmentUpdateTransaction,
} from "../cache-owners/environment-workspace-cache-owner";

type UpdateEnvironmentMutationRequest = {
  id: string;
} & UpdateEnvironmentRequest;

export function useRequestEnvironmentAction() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to run environment action.",
      showErrorToast: false,
    },
    mutationFn: ({
      id,
      ...request
    }: RequestEnvironmentActionMutationRequest): Promise<EnvironmentActionResponse> => {
      switch (request.action) {
        case "commit":
          return sdk.environments.commit({ environmentId: id });
        case "pull_request_ready":
          return sdk.environments.markPullRequestReady({ environmentId: id });
        case "pull_request_merge":
          return sdk.environments.mergePullRequest({
            environmentId: id,
            method: request.options.method,
          });
        case "pull_request_draft":
          return sdk.environments.markPullRequestDraft({ environmentId: id });
      }
    },
    onMutate: (
      variables,
    ): EnvironmentPullRequestActionTransaction | undefined => {
      if (
        variables.action === "pull_request_ready" ||
        variables.action === "pull_request_draft"
      ) {
        return beginEnvironmentPullRequestActionTransaction({
          action: variables.action,
          environmentId: variables.id,
          queryClient,
        });
      }

      return undefined;
    },
    onError: (_error, _variables, transaction) => {
      rollbackEnvironmentPullRequestActionTransaction({
        queryClient,
        transaction,
      });
    },
    onSuccess: (_response, variables) => {
      completeEnvironmentPullRequestActionTransaction({
        environmentId: variables.id,
        queryClient,
      });
    },
  });
}

export function useUpdateEnvironment() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to update environment.",
      showErrorToast: false,
    },
    mutationFn: ({ id, ...request }: UpdateEnvironmentMutationRequest) => {
      if (request.name !== undefined) {
        return sdk.environments.update({
          environmentId: id,
          name: request.name,
          ...(request.mergeBaseBranch !== undefined
            ? { mergeBaseBranch: request.mergeBaseBranch }
            : {}),
        });
      }

      if (request.mergeBaseBranch !== undefined) {
        return sdk.environments.update({
          environmentId: id,
          mergeBaseBranch: request.mergeBaseBranch,
        });
      }

      throw new Error("Environment update requires at least one field");
    },
    onMutate: ({
      id,
      mergeBaseBranch,
      name,
    }): EnvironmentUpdateTransaction | undefined =>
      name === undefined && mergeBaseBranch === undefined
        ? undefined
        : beginEnvironmentUpdateTransaction({
            environmentId: id,
            mergeBaseBranch,
            name,
            queryClient,
          }),
    onError: (_error, _variables, transaction) => {
      rollbackEnvironmentUpdateTransaction({ queryClient, transaction });
    },
    onSuccess: (environment: Environment, _variables, transaction) => {
      completeEnvironmentUpdateTransaction({
        environment,
        queryClient,
        transaction,
      });
    },
  });
}
