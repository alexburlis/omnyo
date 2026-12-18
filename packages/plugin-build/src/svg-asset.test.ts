import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN_ICON_MAX_BYTES } from "@omnyo/domain";
import { describe, expect, it } from "vitest";
import {
  assertValidPluginCompactIconSvg,
  assertValidPluginIconSvg,
  assertValidPluginLogoSvg,
} from "./svg-asset.js";

const LABEL = 'omnyo.branding.experimental_icons["receipt"]';

const LOGO = 'manifest omnyo.branding.logo.light ("./logo.svg")';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function discoverFirstPartyBrandingSvgs(): string[] {
  const files: string[] = [];

  for (const pluginsDir of ["plugins", "examples/plugins"]) {
    for (const plugin of readdirSync(join(REPO_ROOT, pluginsDir))) {
      const iconsDir = join(REPO_ROOT, pluginsDir, plugin, "icons");

      if (!existsSync(iconsDir)) continue;

      for (const file of readdirSync(iconsDir)) {
        if (file.endsWith(".svg")) {
          files.push(`${pluginsDir}/${plugin}/icons/${file}`);
        }
      }
    }
  }

  return files.sort();
}

const FIRST_PARTY_BRANDING_SVGS = discoverFirstPartyBrandingSvgs();

const LATIN1_SVG: Uint8Array = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><title>Café</title><path d="M0 0h4v4z"/></svg>',
  "latin1",
);

const SAFE_LOGO_EXPORTS: Array<[string, Uint8Array]> = [
  [
    "an Inkscape export: a sodipodi namedview, RDF metadata, inkscape attributes",
    encode(
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' +
        "<!-- Created with Inkscape (http://www.inkscape.org/) -->\n" +
        '<svg xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:cc="http://creativecommons.org/ns#" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:svg="http://www.w3.org/2000/svg" xmlns="http://www.w3.org/2000/svg" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="64" height="64" viewBox="0 0 64 64" version="1.1" id="svg8" inkscape:version="1.3 (0e150ed, 2023-07-21)" sodipodi:docname="logo.svg">\n' +
        '<sodipodi:namedview id="base" pagecolor="#ffffff" bordercolor="#666666" inkscape:current-layer="layer1"/>\n' +
        '<metadata id="metadata5"><rdf:RDF><cc:Work rdf:about=""><dc:format>image/svg+xml</dc:format><dc:type rdf:resource="http://purl.org/dc/dcmitype/StillImage"/><dc:title></dc:title></cc:Work></rdf:RDF></metadata>\n' +
        '<g inkscape:label="Layer 1" inkscape:groupmode="layer" id="layer1"><path style="fill:#000000;stroke:none" d="M0 0h64v64H0z" id="path1" inkscape:connector-curvature="0"/></g>\n' +
        "</svg>\n",
    ),
  ],
  [
    "a Figma/Sketch export embedding a raster as a data:image/png behind a pattern",
    encode(
      '<svg width="64" height="64" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">' +
        '<rect width="64" height="64" fill="url(#pattern0)"/>' +
        '<defs><pattern id="pattern0" patternContentUnits="objectBoundingBox" width="1" height="1"><use xlink:href="#image0" transform="scale(0.015625)"/></pattern>' +
        '<image id="image0" width="64" height="64" xlink:href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="/></defs>' +
        "</svg>",
    ),
  ],
  [
    "artwork using style, same-document gradients, and safe animations",
    encode(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 64 64">' +
        "<style>.a{fill:#f00}</style>" +
        '<defs><linearGradient id="g"/><symbol id="s"><path d="M0 0h4v4z"/></symbol></defs>' +
        '<image href="#s" width="4" height="4"/><use xlink:href="#s"/>' +
        '<circle class="a" fill="url(#g)" r="4"/>' +
        '<animate attributeName="opacity" from="0" to="1" dur="1s"/>' +
        "</svg>",
    ),
  ],
  ["Latin-1 bytes", LATIN1_SVG],
];

const SHARED_XSS_AND_EXTERNAL_VECTORS: Array<[string, string, RegExp]> = [
  [
    "script",
    '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
    /must not contain a <script> element/i,
  ],
  [
    "an upper-cased SCRIPT under an un-namespaced root",
    "<svg><SCRIPT>1</SCRIPT></svg>",
    /must not contain a <SCRIPT> element/,
  ],
  [
    "a script in another namespace",
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml"><h:script>1</h:script></svg>',
    /must not contain a <h:script> element|outside the SVG namespace/,
  ],
  [
    "an SVG-Tiny handler",
    '<svg xmlns="http://www.w3.org/2000/svg"><handler type="text/ecmascript">1</handler></svg>',
    /must not contain a <handler> element/,
  ],
  [
    "an SVG-Tiny listener",
    '<svg xmlns="http://www.w3.org/2000/svg"><listener event="click" handler="#h"/></svg>',
    /must not contain a <listener> element/,
  ],
  [
    "foreignObject",
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">xss</div></foreignObject></svg>',
    /must not contain a <foreignObject> element/i,
  ],
  [
    "an on* attribute",
    '<svg xmlns="http://www.w3.org/2000/svg"><path onclick="x()" d="M0 0"/></svg>',
    /must not contain a <path onclick> event handler attribute/,
  ],
  [
    "a mixed-case on* attribute on the root",
    '<svg OnLoad="x()"/>',
    /must not contain a <svg OnLoad> event handler attribute/,
  ],
  [
    "a SMIL event attribute",
    '<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="opacity" onbegin="x()"/></svg>',
    /must not contain a <animate onbegin> event handler attribute/,
  ],
  [
    "a javascript: href",
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="javascript:alert(1)"/></svg>',
    /must not contain a javascript: URL/,
  ],
  [
    "a javascript: xlink:href in mixed case behind leading whitespace",
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="  JavaScript:alert(1)"/></svg>',
    /must not contain a javascript: URL/,
  ],
  [
    "a javascript: href split by an encoded newline and tab",
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="java&#10;scr&#9;ipt:alert(1)"/></svg>',
    /must not contain a javascript: URL/,
  ],
  [
    "a vbscript: href",
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="vbscript:msgbox(1)"/></svg>',
    /must not contain a vbscript: URL/,
  ],
  [
    "a data:text/html href",
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;"/></svg>',
    /must not contain a data:text\/html URL/,
  ],
  [
    "a data: text/html href with whitespace",
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="DATA: text/html;base64,PHNjcmlwdD4="/></svg>',
    /must not contain a data:text\/html URL/,
  ],
  [
    "an SVG data URL",
    '<svg><use href="data:image/svg+xml;base64,PHN2Zy8+"/></svg>',
    /must not contain a data: URL/,
  ],
  [
    "an external http:// href",
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="http://evil.example/x.svg#p"/></svg>',
    /only same-document "#" references/,
  ],
  [
    "an external https:// href",
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/x.svg#p"/></svg>',
    /only same-document "#" references/,
  ],
  [
    "an external url(https://...) in a fill attribute",
    '<svg xmlns="http://www.w3.org/2000/svg"><path fill="url(https://evil.example/p.svg#g)" d="M0 0"/></svg>',
    /only same-document "url\(#…\)" references/,
  ],
  [
    "an external url(http://...) in a style attribute",
    '<svg xmlns="http://www.w3.org/2000/svg"><path style="fill:url(http://evil.example/p.svg#g)" d="M0 0"/></svg>',
    /only same-document "url\(#…\)" references/,
  ],
  [
    "a CSS-escaped url() bypass attempt",
    '<svg xmlns="http://www.w3.org/2000/svg"><path style="fill:u\\72l(https://evil.example/x.svg#g)" d="M0 0"/></svg>',
    /CSS escape/,
  ],
  [
    "a DOCTYPE declaration",
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>',
    /must not contain a doctype declaration/,
  ],
  [
    "an ENTITY declaration",
    '<!DOCTYPE svg [<!ENTITY m "x">]><svg xmlns="http://www.w3.org/2000/svg">&m;</svg>',
    /must not contain a doctype declaration/,
  ],
];

describe("assertValidPluginCompactIconSvg (omnyo.branding.icon, marketplace icons)", () => {
  it("accepts clean monochrome SVG icons with same-document references", () => {
    expect(() =>
      assertValidPluginCompactIconSvg(
        encode(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><path id="p" d="M0 0h4v4z"/></defs><use href="#p"/></svg>',
        ),
      ),
    ).not.toThrow();
  });

  it.each(SHARED_XSS_AND_EXTERNAL_VECTORS)(
    "rejects %s and names the field",
    (_case, svg, expected) => {
      expect(() =>
        assertValidPluginCompactIconSvg(encode(svg), "icon"),
      ).toThrow(expected);
      expect(() =>
        assertValidPluginCompactIconSvg(encode(svg), "icon"),
      ).toThrow("manifest icon");
    },
  );

  it.each([
    [
      "a processing instruction",
      '<?xml-stylesheet href="x.css"?><svg/>',
      /must not contain processing instructions/,
    ],
    ["malformed XML", "<svg><g></svg>", /is not valid SVG XML/],
    ["a non-svg root", "<html/>", /must have an <svg> root element/],
    [
      "a root outside the SVG namespace",
      '<svg xmlns="http://www.w3.org/1999/xhtml"/>',
      /must have an <svg> root element/,
    ],
    [
      "an element outside the SVG namespace",
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml"><h:div/></svg>',
      /outside the SVG namespace/,
    ],
  ])("rejects %s and names the field", (_case, svg, expected) => {
    expect(() => assertValidPluginCompactIconSvg(encode(svg), "icon")).toThrow(
      expected,
    );
    expect(() => assertValidPluginCompactIconSvg(encode(svg), "icon")).toThrow(
      "manifest icon",
    );
  });

  it("rejects bytes that are not UTF-8, naming omnyo.branding.icon by default", () => {
    expect(() => assertValidPluginCompactIconSvg(LATIN1_SVG)).toThrow(
      "manifest omnyo.branding.icon must contain valid UTF-8 SVG bytes",
    );
  });
});

describe("assertValidPluginLogoSvg (SVG logos and provider icons, at build)", () => {
  it.each(SAFE_LOGO_EXPORTS)("accepts %s", (_case, bytes) => {
    expect(() => assertValidPluginLogoSvg(bytes, LOGO)).not.toThrow();
  });

  it.each([
    ...SHARED_XSS_AND_EXTERNAL_VECTORS,
    [
      "a script under an unbound prefix",
      "<svg><x:script>1</x:script></svg>",
      /must not contain a <x:script> element/,
    ],
    [
      "a javascript: href on an image",
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="javascript:alert(1)"/></svg>',
      /must not contain a javascript: URL in <image href>/,
    ],
    [
      "an external link on an anchor element",
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 64 64"><a xlink:href="https://example.com" target="_blank"><path d="M0 0h64v64H0z"/></a></svg>',
      /only same-document "#" references/,
    ],
    [
      "an external image href",
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/x.png"/></svg>',
      /only same-document "#" references/,
    ],
    [
      "a raw standalone ENTITY string in malformed markup",
      '<svg><!ENTITY xxe SYSTEM "file:///etc/passwd"></svg>',
      /must not contain a doctype declaration/,
    ],
  ])("refuses %s and opens with the subject", (_case, svg, expected) => {
    expect(() => assertValidPluginLogoSvg(encode(svg), LOGO)).toThrow(expected);
    expect(() => assertValidPluginLogoSvg(encode(svg), LOGO)).toThrow(LOGO);
  });

  it("finds a script vector behind malformed markup", () => {
    expect(() =>
      assertValidPluginLogoSvg(
        encode("<svg><g><script>1</script></svg>"),
        LOGO,
      ),
    ).toThrow(/must not contain a <script> element/);
  });

  it("does not mistake a non-event attribute for a vector", () => {
    expect(() =>
      assertValidPluginLogoSvg(
        encode(
          '<svg xmlns="http://www.w3.org/2000/svg"><stop offset="1" opacity="1"/><marker orient="auto"/><feComposite operator="over"/></svg>',
        ),
        LOGO,
      ),
    ).not.toThrow();
  });

  it.each(FIRST_PARTY_BRANDING_SVGS)(
    "passes the build rules for the shipped %s",
    (relative) => {
      const bytes = new Uint8Array(readFileSync(join(REPO_ROOT, relative)));
      expect(() => assertValidPluginLogoSvg(bytes, relative)).not.toThrow();
    },
  );

  it("finds the SVGs first-party and example plugins ship under icons/", () => {
    expect(FIRST_PARTY_BRANDING_SVGS.length).toBeGreaterThan(0);
  });
});

describe("assertValidPluginIconSvg", () => {
  it("accepts a plain monochrome shape, with same-document references", () => {
    expect(() =>
      assertValidPluginIconSvg(
        encode(
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24">' +
            '<defs><path id="p" d="M2 2h20v20H2z"/></defs>' +
            '<use href="#p" fill="currentColor"/><use xlink:href="#p"/>' +
            '<linearGradient id="g"/><circle fill="url(#g)" style="stroke:url( \'#g\' )" r="4"/>' +
            '<animate attributeName="opacity" from="0" to="1" dur="1s"/>' +
            "</svg>",
        ),
        LABEL,
      ),
    ).not.toThrow();
    expect(() =>
      assertValidPluginIconSvg(encode('<svg><circle r="4"/></svg>'), LABEL),
    ).not.toThrow();
  });

  it.each([
    [
      "script",
      '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
      /<script> element/,
    ],
    [
      "an upper-cased SCRIPT under an un-namespaced root",
      "<svg><SCRIPT>1</SCRIPT></svg>",
      /<SCRIPT> element/,
    ],
    ["iframe", "<svg><iframe/></svg>", /<iframe> element/],
    [
      "an SVG-Tiny handler",
      '<svg xmlns="http://www.w3.org/2000/svg"><handler type="text/ecmascript">1</handler></svg>',
      /<handler> element/,
    ],
    [
      "an SVG-Tiny listener",
      '<svg xmlns="http://www.w3.org/2000/svg"><listener event="click" handler="#h"/></svg>',
      /<listener> element/,
    ],
    [
      "foreignObject",
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>',
      /<foreignObject> element/,
    ],
    [
      "image",
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="#x"/></svg>',
      /<image> element/,
    ],
    [
      "a",
      '<svg xmlns="http://www.w3.org/2000/svg"><a><path d="M0 0"/></a></svg>',
      /<a> element/,
    ],
    [
      "style",
      '<svg xmlns="http://www.w3.org/2000/svg"><style>*{}</style></svg>',
      /<style> element/,
    ],
    [
      "an on* attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path onclick="x()" d="M0 0"/></svg>',
      /onclick> event handler/,
    ],
    [
      "an external href",
      '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://example.com/x.svg#p"/></svg>',
      /only same-document "#" references/,
    ],
    [
      "an external xlink:href",
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="x.svg#p"/></svg>',
      /only same-document "#" references/,
    ],
    [
      "an element outside the SVG namespace",
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml"><h:div/></svg>',
      /outside the SVG namespace/,
    ],
    [
      "an external url() in a style attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path style="fill:url(https://example.com/p.svg#g)" d="M0 0"/></svg>',
      /only same-document "url\(#…\)" references/,
    ],
    [
      "an external url() in a paint attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path fill="url(\'https://example.com/p.svg#g\')" d="M0 0"/></svg>',
      /only same-document "url\(#…\)" references/,
    ],
    [
      "an external url() in a filter attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path filter="url(//example.com/f.svg#f)" d="M0 0"/></svg>',
      /only same-document "url\(#…\)" references/,
    ],
    [
      "an external url() in a mask attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path mask="url(data:image/svg+xml,x)" d="M0 0"/></svg>',
      /only same-document "url\(#…\)" references/,
    ],
    [
      "an external url() in a marker attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path marker-start="url(https://example.com/m.svg#m)" d="M0 0"/></svg>',
      /only same-document "url\(#…\)" references/,
    ],
    [
      "an external url() in a cursor attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path cursor="url(https://example.com/c.cur)" d="M0 0"/></svg>',
      /only same-document "url\(#…\)" references/,
    ],
    [
      "a CSS-escaped url() in a style attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path style="fill:u\\72l(https://example.com/x.svg#g)" d="M0 0"/></svg>',
      /CSS escape in <path style>/,
    ],
    [
      "a CSS-escaped url() in a paint attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path fill="u\\72l(https://example.com/x.svg#g)" d="M0 0"/></svg>',
      /CSS escape in <path fill>/,
    ],
    [
      "a CSS-escaped url() in a SMIL set of style",
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"><set attributeName="style" to="fill:u\\72l(https://example.com/x.svg#g)"/></path></svg>',
      /CSS escape in <set to>/,
    ],
    [
      "a CSS-escaped url() in SMIL animate values of fill",
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"><animate attributeName="fill" values="u\\72l(https://example.com/x.svg#g);red" dur="1s"/></path></svg>',
      /CSS escape in <animate values>/,
    ],
    [
      "an external image-set() in a style attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path style="mask-image:image-set(\'https://example.com/m.svg\' 1x)" d="M0 0"/></svg>',
      /only same-document "url\(#…\)" references/,
    ],
    [
      "an external image() in a style attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path style="mask-image:image(\'https://example.com/m.svg\')" d="M0 0"/></svg>',
      /only same-document "url\(#…\)" references/,
    ],
    [
      "an external src() in a style attribute",
      '<svg xmlns="http://www.w3.org/2000/svg"><path style="mask-image:src(\'https://example.com/m.svg\')" d="M0 0"/></svg>',
      /only same-document "url\(#…\)" references/,
    ],
    [
      "a SMIL animation of href",
      '<svg xmlns="http://www.w3.org/2000/svg"><use href="#p"><animate attributeName="href" to="https://example.com/x.svg#p"/></use></svg>',
      /must not animate "href"/,
    ],
    [
      "a SMIL set of an event handler",
      '<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="onload" to="x()"/></svg>',
      /must not animate "onload"/,
    ],
    [
      "a SMIL animation of xlink:href",
      '<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="xlink:href" to="#p"/></svg>',
      /must not animate "xlink:href"/,
    ],
    [
      "xml:base",
      '<svg xmlns="http://www.w3.org/2000/svg" xml:base="https://example.com/"><use href="#p"/></svg>',
      /<svg xml:base> attribute/,
    ],
    ["a doctype", '<!DOCTYPE svg [<!ENTITY m "x">]><svg>&m;</svg>', /doctype/],
    ["a non-svg root", "<html/>", /<svg> root element/],
  ])("rejects %s and names the icon", (_case, svg, expected) => {
    expect(() => assertValidPluginIconSvg(encode(svg), LABEL)).toThrow(
      expected,
    );
    expect(() => assertValidPluginIconSvg(encode(svg), LABEL)).toThrow(LABEL);
  });

  it("reports malformed XML before a rule the broken markup also breaks", () => {
    expect(() =>
      assertValidPluginIconSvg(encode("<svg><script>1</script>"), LABEL),
    ).toThrow(/not valid SVG XML/);
  });

  it("rejects a file over the byte cap before parsing it", () => {
    const padding = " ".repeat(PLUGIN_ICON_MAX_BYTES);
    expect(() =>
      assertValidPluginIconSvg(encode(`<svg>${padding}</svg>`), LABEL),
    ).toThrow(/the limit is/);
  });
});
