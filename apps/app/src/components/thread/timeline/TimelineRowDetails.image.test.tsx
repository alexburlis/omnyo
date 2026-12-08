// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { imageViewRow } from "@/test/fixtures/thread-timeline-rows";
import { WorkRowBody } from "./TimelineRowDetails";

afterEach(cleanup);

const ORIGINAL = "/api/v1/threads/thread-1/host-files/tmp/dashboard-main.png";

function inlineImage() {
  const image = screen
    .getByRole("button", { name: "Open image preview: dashboard-main.png" })
    .querySelector("img");

  if (image === null) throw new Error("Missing inline image");

  return image;
}

it("shows viewed images from a fast responsive derivative and opens the exact original", async () => {
  render(
    <WorkRowBody
      row={imageViewRow({ threadId: "thread-1" })}
      workspaceRootPath={undefined}
    />,
  );

  const image = inlineImage();
  expect(image.getAttribute("src")).toBe(
    `${ORIGINAL}?thumbnailWidth=640&thumbnailMode=fast`,
  );
  expect(image.getAttribute("srcset")).toBe(
    `${ORIGINAL}?thumbnailWidth=320&thumbnailMode=fast 1x, ${ORIGINAL}?thumbnailWidth=640&thumbnailMode=fast 2x, ${ORIGINAL}?thumbnailWidth=960&thumbnailMode=fast 3x`,
  );
  fireEvent.click(image);
  await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());

  const lightboxImg = within(screen.getByRole("dialog")).getByRole("img", {
    name: "Viewed image: dashboard-main.png",
  });

  expect(lightboxImg.getAttribute("src")).toBe(
    `${ORIGINAL}?thumbnailWidth=2048&thumbnailMode=fast`,
  );
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(lightboxImg.getAttribute("src")).toBe(ORIGINAL);
});

it("uses fast responsive previews for generated images while opening the exact original", async () => {
  render(
    <WorkRowBody
      row={{
        ...imageViewRow({ threadId: "thread-1" }),
        workKind: "image-generation",
        prompt: null,
        error: null,
        transparentBackground: false,
      }}
      workspaceRootPath={undefined}
    />,
  );

  const image = inlineImage();
  expect(image.getAttribute("src")).toBe(
    `${ORIGINAL}?thumbnailWidth=640&thumbnailMode=fast`,
  );
  expect(image.getAttribute("srcset")).toContain(
    "thumbnailWidth=320&thumbnailMode=fast 1x",
  );
  fireEvent.click(image);
  await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());

  const lightboxImg = within(screen.getByRole("dialog")).getByRole("img", {
    name: "Generated image: dashboard-main.png",
  });

  expect(lightboxImg.getAttribute("src")).toBe(
    `${ORIGINAL}?thumbnailWidth=2048&thumbnailMode=fast`,
  );
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(lightboxImg.getAttribute("src")).toBe(ORIGINAL);
});
