const unavailable = '[data-state="closed"], [data-omnyo-retention-hidden], [hidden], [inert]';

export function blockingModalOwnsInput(document: Document): boolean {
  const surfaces = document.querySelectorAll('[aria-modal="true"], [role="alertdialog"]');

  return Array.from(surfaces).some(
    (surface) =>
      surface.closest(unavailable) === null && !surface.closest("[data-self-improvement]"),
  );
}

export function foregroundOwnsInput(document: Document): boolean {
  const surfaces = document.querySelectorAll(
    '[aria-modal="true"], [role="alertdialog"], [data-omnyo-portaled-overlay][role="dialog"]',
  );

  return Array.from(surfaces).some(
    (surface) =>
      surface.closest(unavailable) === null && !surface.closest("[data-self-improvement]"),
  );
}

// Retained drawers and passive hints must not swallow the next pick or Escape.
const childLayer = [
  ".self-improvement-picker ~ [data-omnyo-portaled-overlay]",
  ".self-improvement-picker ~ [data-radix-popper-content-wrapper] [data-omnyo-portaled-overlay]",
].join(",");

export function hasActiveChildLayer(document: Document): boolean {
  return Array.from(document.querySelectorAll(childLayer)).some(
    (surface) =>
      !surface.closest(unavailable) &&
      !surface.matches('[role="tooltip"], [data-omnyo-native-occlusion="passive"]'),
  );
}
