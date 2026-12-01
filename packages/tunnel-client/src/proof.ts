export const TUNNEL_PROOF_HEADER = "x-omnyo-tunnel-proof";

const TUNNEL_PROOF_REGISTRY_KEY = Symbol.for(
  "omnyo.tunnelClient.proofsByOrigin.v1",
);

function getTunnelProofRegistry(): Map<string, string> {
  const existing = Reflect.get(globalThis, TUNNEL_PROOF_REGISTRY_KEY);

  if (existing instanceof Map) {
    return existing;
  }

  const created = new Map<string, string>();
  Reflect.set(globalThis, TUNNEL_PROOF_REGISTRY_KEY, created);

  return created;
}

function normalizeLoopbackOrigin(loopbackBaseUrl: string): string {
  return new URL(loopbackBaseUrl).origin;
}

export function registerTunnelProof(
  loopbackBaseUrl: string,
  token: string,
): () => void {
  const registry = getTunnelProofRegistry();
  const origin = normalizeLoopbackOrigin(loopbackBaseUrl);
  registry.set(origin, token);

  return () => {
    if (registry.get(origin) === token) {
      registry.delete(origin);
    }
  };
}

export function getTunnelProof(loopbackBaseUrl: string): string | undefined {
  try {
    return getTunnelProofRegistry().get(
      normalizeLoopbackOrigin(loopbackBaseUrl),
    );
  } catch {
    return undefined;
  }
}
