import {
  desktopPaletteTokens,
  omnyoDesktopWindowPaletteSchema,
  type OmnyoDesktopWindowPalette,
} from "@omnyo/desktop-contract";

export function readDesktopWindowPalette(): OmnyoDesktopWindowPalette {
  const canvas = document.createElement("canvas");
  canvas.width = desktopPaletteTokens.length;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (!context) throw new Error("Cannot resolve desktop theme colors");

  const strip = document.createElement("span");
  strip.hidden = true;

  const probes = desktopPaletteTokens.map((token) => {
    const probe = document.createElement("span");
    probe.style.setProperty("color", `var(--${token})`, "important");
    strip.appendChild(probe);

    return probe;
  });

  document.body.appendChild(strip);

  try {
    probes.forEach((probe, index) => {
      context.fillStyle = window.getComputedStyle(probe).color;
      context.fillRect(index, 0, 1, 1);
    });
  } finally {
    strip.remove();
  }

  const pixels = context.getImageData(0, 0, canvas.width, 1).data;

  const colors = Object.fromEntries(
    desktopPaletteTokens.map((token, index) => {
      const rgba = pixels.subarray(index * 4, index * 4 + 4);

      return [
        token,
        "#" +
          Array.from(rgba, (channel) =>
            channel.toString(16).padStart(2, "0"),
          ).join(""),
      ];
    }),
  );

  return omnyoDesktopWindowPaletteSchema.parse({
    scheme: document.documentElement.classList.contains("dark")
      ? "dark"
      : "light",
    colors,
  });
}
