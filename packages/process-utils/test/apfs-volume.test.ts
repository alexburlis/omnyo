import { expect, it } from "vitest";
import { apfsVolumeId } from "../src/apfs-volume.js";

const uuid = "28D0FB17-91EA-44DA-9CAD-1234567890AB";

const volume = (name: string, id: string) =>
  "+-o Volume  <class AppleAPFSVolume>\n    {\n" +
  '      "UUID" = "' +
  id +
  '"\n' +
  '      "BSD Name" = "' +
  name +
  '"\n    }\n';

it("uses the volume UUID of the exact device only", () => {
  const listing = volume("disk1s11", "other") + volume("disk1s1", uuid);

  expect(apfsVolumeId(listing, "disk1s1")).toBe(uuid.toLowerCase());
  expect(apfsVolumeId(listing, "disk1s")).toBeUndefined();
  expect(apfsVolumeId(listing, "disk1s11")).toBeUndefined();
});

it("rejects ambiguous records and unrelated group UUIDs", () => {
  const entry = volume("disk1s1", uuid);

  expect(apfsVolumeId(entry + entry, "disk1s1")).toBeUndefined();
  expect(
    apfsVolumeId(entry.replace('"UUID"', '"VolGroupUUID"'), "disk1s1"),
  ).toBeUndefined();
});
