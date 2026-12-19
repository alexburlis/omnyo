import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WIDTH = 660;

const HEIGHT = 400;

const __dirname = dirname(fileURLToPath(import.meta.url));

const assetsDir = resolve(__dirname, "..", "assets");

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="${WIDTH}" y2="${HEIGHT}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#17181c" />
      <stop offset="0.52" stop-color="#111215" />
      <stop offset="1" stop-color="#0d0e11" />
    </linearGradient>
    <radialGradient id="glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(330 82) rotate(90) scale(230 340)">
      <stop offset="0" stop-color="#ff4f17" stop-opacity="0.16" />
      <stop offset="0.55" stop-color="#ff4f17" stop-opacity="0.045" />
      <stop offset="1" stop-color="#ff4f17" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="spot-left" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(185 215) rotate(90) scale(92 92)">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.065" />
      <stop offset="1" stop-color="#ffffff" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="spot-right" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(475 215) rotate(90) scale(92 92)">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.045" />
      <stop offset="1" stop-color="#ffffff" stop-opacity="0" />
    </radialGradient>
    <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse">
      <circle cx="11" cy="11" r="0.85" fill="#ffffff" fill-opacity="0.055" />
    </pattern>
    <linearGradient id="arrow" x1="278" y1="215" x2="382" y2="215" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.18" />
      <stop offset="0.6" stop-color="#ffffff" stop-opacity="0.46" />
      <stop offset="1" stop-color="#ff6b3d" stop-opacity="0.85" />
    </linearGradient>
    <mask id="dots-mask">
      <radialGradient id="dots-fade" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(330 200) rotate(90) scale(195 315)">
        <stop offset="0" stop-color="#ffffff" stop-opacity="1" />
        <stop offset="0.7" stop-color="#ffffff" stop-opacity="0.55" />
        <stop offset="1" stop-color="#ffffff" stop-opacity="0" />
      </radialGradient>
      <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#dots-fade)" />
    </mask>
  </defs>

  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)" />
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#glow)" />
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#dots)" mask="url(#dots-mask)" />

  <g transform="translate(278 44)">
    <g transform="scale(0.56)">
      <path d="M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z" fill="#f4f5f7" />
      <circle cx="49.5" cy="14.5" r="6.5" fill="#ff4f17" />
    </g>
    <text x="44" y="26" fill="#f4f5f7" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Helvetica Neue', sans-serif" font-size="22" font-weight="600" letter-spacing="-0.4">Omnyo</text>
  </g>

  <circle cx="185" cy="215" r="92" fill="url(#spot-left)" />
  <circle cx="475" cy="215" r="92" fill="url(#spot-right)" />

  <rect x="111" y="141" width="148" height="148" rx="34" fill="#ffffff" fill-opacity="0.028" stroke="#ffffff" stroke-opacity="0.11" stroke-width="1" />
  <rect x="401" y="141" width="148" height="148" rx="34" fill="#ffffff" fill-opacity="0.022" stroke="#ffffff" stroke-opacity="0.11" stroke-width="1" stroke-dasharray="4 4" />

  <g>
    <line x1="286" y1="215" x2="370" y2="215" stroke="url(#arrow)" stroke-width="2" stroke-linecap="round" />
    <path d="M362 206 L372 215 L362 224" stroke="#ff6b3d" stroke-opacity="0.9" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
  </g>

  <text x="330" y="344" text-anchor="middle" fill="#a1a5b0" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', sans-serif" font-size="13" font-weight="500" letter-spacing="-0.1">Drag Omnyo to Applications</text>
</svg>
`;

const tempDir = mkdtempSync(join(tmpdir(), "omnyo-dmg-bg-"));

try {
  const svgPath = join(tempDir, "dmg-background.svg");
  writeFileSync(svgPath, svg, "utf8");

  for (const [scale, fileName] of [
    [1, "dmg-background.png"],
    [2, "dmg-background@2x.png"],
  ]) {
    execFileSync("rsvg-convert", [
      "-w",
      String(WIDTH * scale),
      "-h",
      String(HEIGHT * scale),
      "-o",
      join(assetsDir, fileName),
      svgPath,
    ]);
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
