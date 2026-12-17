const unavailable = '[data-state="closed"], [data-omnyo-retention-hidden], [hidden], [inert]';

export function foregroundOwnsInput(document: Document): boolean {
  const surfaces = document.querySelectorAll(
    '[aria-modal="true"], [role="alertdialog"], [data-omnyo-portaled-overlay][role="dialog"]',
  );

  return Array.from(surfaces).some(
    (surface) =>
      surface.closest(unavailable) === null && !surface.closest("[data-self-improvement]"),
  );
}
