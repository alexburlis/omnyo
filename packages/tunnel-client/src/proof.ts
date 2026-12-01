export const TUNNEL_PROOF_HEADER = "x-omnyo-tunnel-proof";

const tunnelProofsByOrigin = new Map<string, string>();

function normalizeLoopbackOrigin(loopbackBaseUrl: string): string {
  return new URL(loopbackBaseUrl).origin;
}

export function registerTunnelProof(
  loopbackBaseUrl: string,
  token: string,
): () => void {
  const origin = normalizeLoopbackOrigin(loopbackBaseUrl);
  tunnelProofsByOrigin.set(origin, token);

  return () => {
    if (tunnelProofsByOrigin.get(origin) === token) {
      tunnelProofsByOrigin.delete(origin);
    }
  };
}

export function getTunnelProof(loopbackBaseUrl: string): string | undefined {
  try {
    return tunnelProofsByOrigin.get(normalizeLoopbackOrigin(loopbackBaseUrl));
  } catch {
    return undefined;
  }
}
