export interface KvSecretStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  delete(key: string): Promise<void>;
}

export interface SecretValueStore {
  get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<void>;
}

export async function moveKvValueToSecret(
  kv: KvSecretStorage,
  secrets: SecretValueStore,
  key: string,
  name: string,
): Promise<void> {
  const row = await kv.get<unknown>(key);

  if (row === undefined) return;
  const value = JSON.stringify(row);
  await secrets.set(name, value);

  if ((await secrets.get(name)) !== value) {
    throw new Error(
      `Secret "${name}" did not read back the value moved from plugin storage key "${key}".`,
    );
  }

  await kv.delete(key);
}

export async function readJsonSecret(
  secrets: Pick<SecretValueStore, "get">,
  name: string,
): Promise<unknown> {
  const value = await secrets.get(name);

  if (value === undefined) return undefined;

  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
