export function isShippableAsset(name) {
  return (
    !name.endsWith(".br") &&
    !name.endsWith(".gz") &&
    !name.endsWith(".map") &&
    !name.startsWith(".")
  );
}
