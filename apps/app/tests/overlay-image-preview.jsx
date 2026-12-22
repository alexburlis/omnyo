import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  PromptImageAnchorContext,
  promptAttachmentKey,
} from "../src/components/promptbox/attachment-anchor-focus";
import { PromptImageAnchorPill } from "../src/components/promptbox/editor/PromptImageAnchorPill";
import {
  assertClipDetected,
  assertReachable,
  nextFrame,
  settle,
} from "./overlay-interactions.mjs";

const attachments = [
  {
    type: "localImage",
    path: "uploads/first.png",
    alias: "Img1",
    name: "first.png",
  },
  {
    type: "localImage",
    path: "uploads/second.png",
    alias: "Img2",
    name: "second.png",
  },
];

function previewImage(color) {
  const canvas = document.createElement("canvas");
  canvas.width = 864;
  canvas.height = 220;
  const paint = canvas.getContext("2d");
  paint.fillStyle = color;
  paint.fillRect(0, 0, canvas.width, canvas.height);

  return canvas.toDataURL();
}

function ImagePills({ sources, showSecond, onView }) {
  const [activeKey, setActiveKey] = useState(null);

  const anchors = {
    activeKey,
    setActiveKey,
    onView,
    resolve: ({ path }) => {
      const attachment = attachments.find((item) => item.path === path);

      return attachment
        ? {
            status: "bound",
            attachment,
            key: promptAttachmentKey(attachment),
            previewSrc: sources.get(path),
          }
        : { status: "missing" };
    },
  };

  const pill = ({ alias, path }) => (
    <PromptImageAnchorPill anchor={{ label: alias, path }} isSelected={false} />
  );

  return (
    <PromptImageAnchorContext.Provider value={anchors}>
      {/* INVARIANT: Both chips sit just outside Browser. The upper preview crosses Find too. */}
      <div style={{ position: "fixed", left: "73%", bottom: 56 }}>
        {pill(attachments[0])}
      </div>
      {showSecond && (
        <div style={{ position: "fixed", left: "73%", top: 180 }}>
          {pill(attachments[1])}
        </div>
      )}
      <button
        id="preview-outside"
        type="button"
        style={{ position: "fixed", left: 16, bottom: 56 }}
      >
        Outside preview
      </button>
    </PromptImageAnchorContext.Provider>
  );
}

function pointer(target, type) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerType: "mouse",
      isPrimary: true,
    }),
  );
}

function key(target, key, code = key) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code,
      bubbles: true,
      cancelable: true,
    }),
  );
}

const cardFor = ({ name }) =>
  document
    .querySelector(`img[alt="${name}"]`)
    ?.closest("[data-omnyo-portaled-overlay]");

export async function* imagePreview() {
  const sources = new Map(
    attachments.map(({ path }, index) => [
      path,
      previewImage(index === 0 ? "#2563eb" : "#059669"),
    ]),
  );

  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);

  let viewed = null;

  const render = (showSecond) =>
    root.render(
      <ImagePills
        sources={sources}
        showSecond={showSecond}
        onView={(attachment) => {
          viewed = attachment;
        }}
      />,
    );

  const chip = ({ alias }) =>
    node.querySelector(`[data-image-anchor="${alias}"]`);

  const [first, second] = attachments;

  const verifyPreview = async (attachment, mode, focused) => {
    const matches = () =>
      cardFor(attachment)?.dataset.state === "open" &&
      (mode !== "passive" ||
        cardFor(attachment).hasAttribute("data-omnyo-native-overlap"));

    for (let i = 0; i < 80 && !matches(); i++) await nextFrame();
    await settle();

    const card = cardFor(attachment);

    const openCards = attachments.filter(
      (item) => cardFor(item)?.dataset.state === "open",
    );

    if (
      !card ||
      node.contains(card) ||
      openCards.length !== 1 ||
      openCards[0] !== attachment ||
      chip(attachment)?.getAttribute("aria-expanded") !== "true" ||
      card.textContent.trim() !== "" ||
      document.activeElement !== focused
    )
      throw new Error(
        `Missing ${mode} preview or focus for ${attachment.alias}`,
      );

    if (mode === "passive") {
      if (
        card.dataset.omnyoNativeOcclusion !== "passive" ||
        !card.hasAttribute("data-omnyo-native-overlap") ||
        getComputedStyle(card).visibility !== "hidden"
      )
        throw new Error(
          `Native view failed to suppress ${attachment.alias} hover`,
        );

      return;
    }

    const image = card.querySelector("img");
    await image.decode();
    await settle();
    assertClipDetected(card);
    const geometry = window.inspectGeometry(card);

    if (
      card.hasAttribute("data-omnyo-native-occlusion") ||
      card.hasAttribute("data-omnyo-native-overlap") ||
      !card.checkVisibility({ visibilityProperty: true }) ||
      !geometry.panels ||
      image.getBoundingClientRect().width <=
        Math.min(256, window.innerWidth - 32) ||
      geometry.issues.length
    )
      throw new Error(
        `Invalid pinned ${attachment.alias} geometry ${JSON.stringify(geometry)}`,
      );

    assertReachable(image);
    assertReachable(chip(attachment));
  };

  const verifyClosed = async (focused) => {
    for (let i = 0; i < 80 && attachments.some(cardFor); i++) await nextFrame();
    await settle();

    if (
      attachments.some(
        (item) =>
          cardFor(item) || chip(item)?.getAttribute("aria-expanded") === "true",
      ) ||
      document.activeElement !== focused
    )
      throw new Error("Image preview failed to close or preserve focus");
  };

  try {
    render(true);
    await settle();
    const primary = chip(first);
    const secondary = chip(second);
    const outside = node.querySelector("#preview-outside");
    assertReachable(primary);
    assertReachable(secondary);
    await Promise.all(
      [primary, secondary].map((element) =>
        element.querySelector("img").decode(),
      ),
    );

    primary.focus();
    await verifyClosed(primary);
    yield {
      label: "image chip focused without preview",
      browser: true,
      find: true,
    };

    pointer(primary, "pointerover");
    await verifyPreview(first, "passive", primary);
    yield {
      label: "passive image preview suppressed",
      browser: true,
      find: true,
    };

    key(primary, "Enter");
    await verifyPreview(first, "pinned", primary);
    yield {
      label: "Enter pins image preview over Browser",
      browser: false,
      find: true,
    };

    pointer(primary, "pointerout");
    pointer(secondary, "pointerover");
    await verifyPreview(second, "passive", primary);
    yield {
      label: "second image takes preview ownership",
      browser: true,
      find: true,
    };

    secondary.focus();
    key(secondary, " ", "Space");
    await verifyPreview(second, "pinned", secondary);
    yield {
      label: "Space pins second image over Browser and Find",
      browser: false,
      find: false,
    };

    key(secondary, "Escape");
    await verifyClosed(secondary);
    yield {
      label: "Escape releases both native views",
      browser: true,
      find: true,
    };

    key(secondary, "Enter");
    await verifyPreview(second, "pinned", secondary);
    yield {
      label: "second image repinned before click away",
      browser: false,
      find: false,
    };

    assertReachable(outside);
    pointer(outside, "pointerdown");
    await verifyClosed(secondary);
    yield {
      label: "outside pointer down releases both native views",
      browser: true,
      find: true,
    };

    const box = secondary.getBoundingClientRect();
    secondary.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
      }),
    );
    await settle();

    const menu = document.querySelector(
      '[role="menu"][aria-label="second.png options"]',
    );

    if (!menu?.closest("[data-omnyo-portaled-overlay]") || node.contains(menu))
      throw new Error("Missing portaled image menu");
    const items = [...menu.querySelectorAll('[role="menuitem"]')];

    for (const item of items) assertReachable(item);

    const view = items.find((item) => item.textContent.trim() === "View image");
    assertReachable(view);
    view.click();

    if (viewed !== second)
      throw new Error("Image menu failed to open the selected image");

    const dismissed = () =>
      !menu.isConnected && document.activeElement === secondary;

    for (let i = 0; i < 80 && !dismissed(); i++) await nextFrame();

    if (menu.isConnected) throw new Error("Image menu stayed open");
    await verifyClosed(secondary);
    yield {
      label: "image menu opens the selected attachment and dismisses",
      browser: true,
      find: true,
    };

    key(secondary, " ", "Space");
    await verifyPreview(second, "pinned", secondary);
    yield {
      label: "second image repinned before removal",
      browser: false,
      find: false,
    };

    render(false);
    await verifyClosed(document.body);

    if (secondary.isConnected || chip(second))
      throw new Error("Pinned image chip survived removal");

    assertReachable(primary);
    yield {
      label: "image removal releases both native views",
      browser: true,
      find: true,
    };
  } finally {
    root.unmount();
    node.remove();
    await settle();
  }
}
