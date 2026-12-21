import { describe, expect, it } from "vitest";
import {
  asPlistDict,
  getPlistArray,
  getPlistNumber,
  getPlistString,
  isPlistDict,
  parsePlist,
} from "../src/cow-workspace/plist.js";

describe("Apple XML plist parser", () => {
  it("parses diskutil image attach plist output", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>system-entities</key>
  <array>
    <dict>
      <key>content-hint</key>
      <string>GUID_partition_scheme</string>
      <key>dev-entry</key>
      <string>disk20</string>
      <key>size</key>
      <integer>64000000</integer>
    </dict>
    <dict>
      <key>content-hint</key>
      <string>Apple_APFS_Volume</string>
      <key>dev-entry</key>
      <string>disk21s1</string>
      <key>filesystem-type</key>
      <string>apfs</string>
      <key>mount-point</key>
      <string>/private/tmp/a &amp; b</string>
    </dict>
  </array>
  <key>encrypted</key>
  <false/>
  <key>mounted</key>
  <true/>
</dict>
</plist>`;

    const dict = asPlistDict(parsePlist(xml));
    expect(dict.encrypted).toBe(false);
    expect(dict.mounted).toBe(true);
    const entities = getPlistArray(dict, "system-entities").filter(isPlistDict);
    expect(entities).toHaveLength(2);
    expect(getPlistString(entities[0]!, "dev-entry")).toBe("disk20");
    expect(getPlistNumber(entities[0]!, "size")).toBe(64000000);
    expect(getPlistString(entities[1]!, "mount-point")).toBe(
      "/private/tmp/a & b",
    );
  });

  it("handles nested dicts, dates, reals, data, and self-closing tags", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>empty</key><string/>
  <key>items</key><array/>
  <key>nested</key><dict><key>ratio</key><real>1.5</real></dict>
  <key>blob</key><data>aGVsbG8=</data>
  <key>when</key><date>2026-12-22T00:00:00Z</date>
</dict>
</plist>`;

    const dict = asPlistDict(parsePlist(xml));
    expect(dict.empty).toBe("");
    expect(dict.items).toEqual([]);
    expect(asPlistDict(dict.nested!).ratio).toBe(1.5);
    expect((dict.blob as Buffer).toString("utf8")).toBe("hello");
    expect((dict.when as Date).toISOString()).toBe("2026-12-22T00:00:00.000Z");
  });

  it("rejects malformed XML", () => {
    expect(() => parsePlist("<plist><dict></plist>")).toThrow();
    expect(() => parsePlist("<notplist/>")).toThrow();
  });
});
