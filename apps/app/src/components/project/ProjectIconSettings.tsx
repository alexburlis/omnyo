import { useRef, useState } from "react";
import type { ProjectResponse } from "@omnyo/server-contract";
import { projectCustomIconSchema } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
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
  const input = useRef<HTMLInputElement>(null);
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
    <SettingsRow className="flex-wrap">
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
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon,image/vnd.microsoft.icon"
        aria-label="Choose project icon"
        className="hidden"
        disabled={preparing}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";

          if (file !== undefined) void save(file);
        }}
      />
      <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:shrink-0">
        <Button
          variant="outline"
          size="sm"
          disabled={preparing}
          onClick={() => input.current?.click()}
        >
          {preparing ? "Preparing…" : "Change icon"}
        </Button>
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
    </SettingsRow>
  );
}
