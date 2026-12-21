import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  CreateProjectRequest,
  CreateProjectSourceRequest,
  AdoptCheckoutRequest,
  ReorderProjectRequest,
  UpdateProjectRequest,
  UploadedPromptAttachment,
} from "@omnyo/server-contract";
import { sdk } from "@/lib/sdk";
import { registerLocalAttachmentPreview } from "@/lib/attachment-local-previews";
import {
  beginProjectCreateTransaction,
  beginProjectDeleteTransaction,
  beginProjectReorderTransaction,
  beginProjectSourceAddLocalTransaction,
  beginProjectSourceRemoveTransaction,
  beginProjectSourceUpdateTransaction,
  beginProjectUpdateTransaction,
  completeProjectCreateTransaction,
  completeProjectDeleteTransaction,
  completeProjectReorderTransaction,
  completeProjectSourceAddLocalTransaction,
  completeProjectSourceRemoveTransaction,
  completeProjectSourceUpdateTransaction,
  completeProjectUpdateTransaction,
  isOptimisticProjectId,
  resolvePendingProjectId,
  resolvePendingProjectSourceId,
  rollbackProjectCreateTransaction,
  rollbackProjectDeleteTransaction,
  rollbackProjectReorderTransaction,
  rollbackProjectSourceAddLocalTransaction,
  rollbackProjectSourceRemoveTransaction,
  rollbackProjectSourceUpdateTransaction,
  rollbackProjectUpdateTransaction,
} from "../cache-owners/project-cache-owner";
import { invalidateProjectSourceQueries } from "../cache-owners/mutation-cache-effects";

interface CreateProjectMutationRequest extends CreateProjectRequest {
  optimisticId?: string;
}

interface AddLocalProjectSourceRequest {
  projectId: string;
  hostId: string;
  path: string;
}

interface UpdateLocalProjectSourceRequest {
  projectId: string;
  sourceId: string;
  path: string;
}

interface DeleteLocalProjectSourceRequest {
  projectId: string;
  sourceId: string;
}

interface UpdateProjectMutationRequest extends UpdateProjectRequest {
  id: string;
}

interface ReorderProjectMutationRequest extends ReorderProjectRequest {
  id: string;
}

interface UploadPromptAttachmentRequest {
  signal?: AbortSignal;
  projectId: string;
  file: File;
}

export function useCreateProject() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to create project.",
    },
    mutationFn: ({
      optimisticId: _optimisticId,
      ...request
    }: CreateProjectMutationRequest) => sdk.projects.create(request),
    onMutate: ({ optimisticId, ...request }) =>
      beginProjectCreateTransaction({
        optimisticId,
        queryClient,
        request,
      }),
    onError: (error, _variables, transaction) => {
      rollbackProjectCreateTransaction({ error, queryClient, transaction });
    },
    onSuccess: (project, _variables, transaction) => {
      completeProjectCreateTransaction({
        project,
        queryClient,
        transaction,
      });
    },
  });
}

export function useUpdateProject(options?: { showErrorToast?: boolean }) {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to update project.",
      showErrorToast: options?.showErrorToast ?? true,
    },
    mutationFn: async ({ id, ...request }: UpdateProjectMutationRequest) =>
      sdk.projects.update({
        projectId: await resolvePendingProjectId(id),
        ...request,
      }),
    onMutate: ({ id, ...patch }) =>
      beginProjectUpdateTransaction({
        patch,
        projectId: id,
        queryClient,
      }),
    onError: (_error, _variables, transaction) => {
      rollbackProjectUpdateTransaction({ queryClient, transaction });
    },
    onSuccess: (project, _variables, transaction) => {
      completeProjectUpdateTransaction({
        project,
        queryClient,
        transaction,
      });
    },
  });
}

export function useReorderProject() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to reorder project.",
    },
    mutationFn: ({
      id,
      previousProjectId,
      nextProjectId,
    }: ReorderProjectMutationRequest) => {
      if (
        !isOptimisticProjectId(id) &&
        (previousProjectId === null ||
          !isOptimisticProjectId(previousProjectId)) &&
        (nextProjectId === null || !isOptimisticProjectId(nextProjectId))
      ) {
        return sdk.projects.reorder({
          projectId: id,
          previousProjectId,
          nextProjectId,
        });
      }

      return Promise.all([
        resolvePendingProjectId(id),
        previousProjectId === null
          ? Promise.resolve(null)
          : resolvePendingProjectId(previousProjectId),
        nextProjectId === null
          ? Promise.resolve(null)
          : resolvePendingProjectId(nextProjectId),
      ]).then(([resolvedId, resolvedPrevious, resolvedNext]) =>
        sdk.projects.reorder({
          projectId: resolvedId,
          previousProjectId: resolvedPrevious,
          nextProjectId: resolvedNext,
        }),
      );
    },
    onMutate: ({ id, previousProjectId, nextProjectId }) =>
      beginProjectReorderTransaction({
        nextProjectId,
        previousProjectId,
        projectId: id,
        queryClient,
      }),
    onError: (_error, _variables, transaction) => {
      rollbackProjectReorderTransaction({ queryClient, transaction });
    },
    onSuccess: (projects, _variables, transaction) => {
      completeProjectReorderTransaction({
        projects,
        queryClient,
        transaction,
      });
    },
  });
}

export function useDeleteProject() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to remove project.",
    },
    mutationFn: async (projectId: string): Promise<void> => {
      await sdk.projects.delete({
        projectId: await resolvePendingProjectId(projectId),
      });
    },
    onMutate: (projectId) =>
      beginProjectDeleteTransaction({ projectId, queryClient }),
    onError: (_error, _variables, transaction) => {
      rollbackProjectDeleteTransaction({ queryClient, transaction });
    },
    onSuccess: (_data, _projectId, transaction) => {
      completeProjectDeleteTransaction({ queryClient, transaction });
    },
  });
}

export function useAddLocalProjectSource() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to add local source.",
    },
    mutationFn: async ({
      projectId,
      hostId,
      path,
    }: AddLocalProjectSourceRequest) =>
      sdk.projects.sources.add({
        projectId: await resolvePendingProjectId(projectId),
        type: "local_path",
        hostId,
        path,
      }),
    onMutate: ({ projectId, hostId, path }) =>
      beginProjectSourceAddLocalTransaction({
        hostId,
        path,
        projectId,
        queryClient,
      }),
    onError: (error, _variables, transaction) => {
      rollbackProjectSourceAddLocalTransaction({
        error,
        queryClient,
        transaction,
      });
    },
    onSuccess: (source, _variables, transaction) => {
      completeProjectSourceAddLocalTransaction({
        queryClient,
        source,
        transaction,
      });
    },
  });
}

interface AddProjectSourceMutationRequest {
  projectId: string;
  request:
    | CreateProjectSourceRequest
    | ({ type: "adopt" } & AdoptCheckoutRequest);
}

export function useAddProjectSource() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      showErrorToast: false,
    },
    mutationFn: async ({
      projectId,
      request,
    }: AddProjectSourceMutationRequest) => {
      const id = await resolvePendingProjectId(projectId);

      if (request.type === "adopt") {
        const { type: _type, ...confirmation } = request;

        return sdk.projects.sources.adoptCheckout({
          projectId: id,
          ...confirmation,
        });
      }

      return sdk.projects.sources.add({ projectId: id, ...request });
    },
    onMutate: ({ projectId, request }) => {
      if (request.type !== "local_path") {
        return undefined;
      }

      return beginProjectSourceAddLocalTransaction({
        hostId: request.hostId,
        path: request.path,
        projectId,
        queryClient,
      });
    },
    onError: (error, _variables, transaction) => {
      rollbackProjectSourceAddLocalTransaction({
        error,
        queryClient,
        transaction,
      });
    },
    onSuccess: (source, _variables, transaction) => {
      if (transaction !== undefined) {
        completeProjectSourceAddLocalTransaction({
          queryClient,
          source,
          transaction,
        });

        return;
      }

      invalidateProjectSourceQueries({
        projectId: source.projectId,
        queryClient,
      });
    },
  });
}

export function useUpdateLocalProjectSource() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to update local source.",
    },
    mutationFn: async ({
      projectId,
      sourceId,
      path,
    }: UpdateLocalProjectSourceRequest) =>
      sdk.projects.sources.update({
        projectId: await resolvePendingProjectId(projectId),
        sourceId: await resolvePendingProjectSourceId(sourceId),
        type: "local_path",
        path,
      }),
    onMutate: ({ projectId, sourceId, path }) =>
      beginProjectSourceUpdateTransaction({
        path,
        projectId,
        queryClient,
        sourceId,
      }),
    onError: (_error, _variables, transaction) => {
      rollbackProjectSourceUpdateTransaction({ queryClient, transaction });
    },
    onSuccess: (source, _variables, transaction) => {
      completeProjectSourceUpdateTransaction({
        queryClient,
        source,
        transaction,
      });
    },
  });
}

export function useDeleteLocalProjectSource() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      errorMessage: "Failed to remove source.",
    },
    mutationFn: async ({
      projectId,
      sourceId,
    }: DeleteLocalProjectSourceRequest): Promise<void> => {
      await sdk.projects.sources.delete({
        projectId: await resolvePendingProjectId(projectId),
        sourceId: await resolvePendingProjectSourceId(sourceId),
      });
    },
    onMutate: ({ projectId, sourceId }) =>
      beginProjectSourceRemoveTransaction({
        projectId,
        queryClient,
        sourceId,
      }),
    onError: (_error, _variables, transaction) => {
      rollbackProjectSourceRemoveTransaction({ queryClient, transaction });
    },
    onSuccess: (_data, _variables, transaction) => {
      completeProjectSourceRemoveTransaction({ queryClient, transaction });
    },
  });
}

export function useUploadPromptAttachment() {
  return useMutation({
    meta: {
      errorMessage: "Failed to upload attachment.",
      showErrorToast: false,
    },
    mutationFn: async ({
      projectId,
      file,
      signal,
    }: UploadPromptAttachmentRequest): Promise<UploadedPromptAttachment> => {
      const uploaded = await sdk.projects.attachments.upload({
        projectId,
        clientFile: file,
        signal,
      });

      registerLocalAttachmentPreview(uploaded.path, file);

      return uploaded;
    },
    retry: false,
  });
}
