const px = (value: number) => `${Math.round(value * 100) / 100}px`;

/**
 * Places the homepage MacBook. The Mac lives in a layer pinned across the hero and the walkthrough, so it holds
 * still while the page scrolls under it. This measures where it rests in the walkthrough (the slot), where it
 * waits in the hero (the spot), and hands both to CSS as custom properties on the track.
 */
export function startMacStage(track: HTMLElement) {
  const hero = track.querySelector<HTMLElement>(".hero");
  const spot = track.querySelector<HTMLElement>("[data-mac-spot]");
  const slot = track.querySelector<HTMLElement>("[data-mac-slot]");
  const section = track.querySelector<HTMLElement>(".walk-section");
  const pin = slot?.closest<HTMLElement>(".pin") ?? null;

  if (!hero || !spot || !slot || !section || !pin) return () => {};

  const place = () => {
    const around = track.getBoundingClientRect();
    const frame = pin.getBoundingClientRect();
    const rest = slot.getBoundingClientRect();
    const from = hero.getBoundingClientRect();
    const wait = spot.getBoundingClientRect();

    if (rest.width === 0) return;

    const x = rest.left - frame.left;
    const y = rest.top - frame.top;

    track.style.setProperty("--slot-x", px(x));
    track.style.setProperty("--slot-y", px(y));
    track.style.setProperty("--slot-w", px(rest.width));
    track.style.setProperty(
      "--walk-top",
      px(section.getBoundingClientRect().top - around.top),
    );
    track.style.setProperty("--hero-dx", px(wait.left - from.left - x));
    track.style.setProperty("--hero-dy", px(wait.top - from.top - y));
    track.style.setProperty(
      "--hero-s",
      String(Math.round((wait.width / rest.width) * 10000) / 10000),
    );
  };

  const sized = new ResizeObserver(place);

  for (const element of [track, hero, spot, slot, pin]) sized.observe(element);
  window.addEventListener("resize", place);
  place();

  return () => {
    sized.disconnect();
    window.removeEventListener("resize", place);
  };
}
