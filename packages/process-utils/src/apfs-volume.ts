export function apfsVolumeId(
  listing: string,
  device: string,
): string | undefined {
  let result: string | undefined;

  for (const volume of listing.split(/^\+-o /mu).slice(1)) {
    const names = [...volume.matchAll(/^      "BSD Name" = "([^"\n]+)"$/gmu)];

    if (!names.some((entry) => entry[1] === device)) continue;

    if (names.length !== 1 || result !== undefined) return undefined;

    const ids = [...volume.matchAll(/^      "UUID" = "([^"\n]+)"$/gmu)];
    const id = ids[0]?.[1];

    if (
      ids.length !== 1 ||
      !id ||
      !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu.test(id)
    )
      return undefined;

    result = id.toLowerCase();
  }

  return result;
}
