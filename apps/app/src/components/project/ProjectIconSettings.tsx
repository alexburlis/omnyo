import { useState } from "react";
import type { ProjectResponse } from "@omnyo/server-contract";
import { projectCustomIconSchema } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { FileDropZone } from "@omnyo/shared-ui/file-drop-zone";
import {
  ProjectFace,
  useConnectedHostIds,
} from "@/components/sidebar/ProjectFace";
import { ErrorDetail } from "@/components/ui/error-detail";
import { SettingsRow } from "@/components/ui/settings-section";
import { useUpdateProject } from "@/hooks/mutations/project-mutations";
import { formatErrorForDisplay } from "@/lib/http-error";

export async function readCustomProjectIcon(file: File): Promise<string> {
  if (
    !/^image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd.microsoft.icon)$/u.test(
      file.type,
    )
  ) {
    throw new Error(
      `This file type (${file.type || "unknown"}) isn't a supported icon. Use a PNG, JPEG, WebP, GIF, SVG or ICO image.`,
    );
  }

  if (file.size > 5 * 1024 * 1024) {
    throw new Error("This image is larger than 5 MB.");
  }

  const url = URL.createObjectURL(file);

  try {
    const image = new Image();
    image.src = url;
    await image.decode();

    const scale = Math.min(
      1,
      96 / Math.max(image.naturalWidth, image.naturalHeight),
    );

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");

    if (context === null)
      throw new Error("This browser couldn't open a canvas to resize it.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const result = projectCustomIconSchema.safeParse(
      canvas.toDataURL("image/png"),
    );

    if (!result.success)
      throw new Error(
        "The resized image doesn't meet the project icon format.",
      );

    return result.data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function ProjectIconSettings({ project }: { project: ProjectResponse }) {
  const update = useUpdateProject({ showErrorToast: false });
  const connectedHostIds = useConnectedHostIds();
  const [preparing, setPreparing] = useState(false);

  const [error, setError] = useState<{
    headline: string;
    detail: string;
  } | null>(null);

  const save = async (file: File) => {
    setError(null);
    setPreparing(true);

    let customIcon: string;

    try {
      customIcon = await readCustomProjectIcon(file);
    } catch (cause) {
      setError({
        headline: "Couldn't prepare this image as an icon.",
        detail: formatErrorForDisplay(cause, "The image could not be read."),
      });

      return;
    } finally {
      setPreparing(false);
    }

    update.mutate(
      { id: project.id, customIcon },
      {
        onError: (cause) =>
          setError({
            headline: "Couldn't save this icon.",
            detail: formatErrorForDisplay(cause, "No error message returned."),
          }),
      },
    );
  };

  return (
    <SettingsRow className="flex-col items-stretch gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className="size-10 shrink-0 overflow-hidden rounded-md"
          aria-hidden="true"
        >
          <ProjectFace
            project={project}
            connectedHostIds={connectedHostIds}
            variant="tile"
          />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Project icon</p>
          {error === null ? null : (
            <div role="alert" className="space-y-1 pt-0.5">
              <p className="text-xs text-destructive-text">{error.headline}</p>
              <ErrorDetail text={error.detail} />
            </div>
          )}
        </div>
        {project.customIcon || project.customIconUrl ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={preparing}
            onClick={() => {
              setError(null);
              update.mutate(
                { id: project.id, customIcon: null },
                {
                  onError: (cause) =>
                    setError({
                      headline: "Couldn't reset this icon.",
                      detail: formatErrorForDisplay(
                        cause,
                        "No error message returned.",
                      ),
                    }),
                },
              );
            }}
          >
            Use automatic icon
          </Button>
        ) : null}
      </div>
      <FileDropZone
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon,image/vnd.microsoft.icon"
        maxBytes={5 * 1024 * 1024}
        file={null}
        onFileSelect={(chosen) => void save(chosen)}
        onFileReject={(message) =>
          setError({
            headline: "Couldn't prepare this image as an icon.",
            detail: message,
          })
        }
        disabled={preparing}
        busy={preparing}
        title="Drop a custom icon image here"
        hint="PNG, JPEG, WebP, GIF, SVG or ICO up to 5 MB"
        className="py-4"
      />
    </SettingsRow>
  );
}
