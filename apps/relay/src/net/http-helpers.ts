export async function readBoundedRequestBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; bytesRead: number }> {
  const declared = request.headers.get("content-length");

  if (declared !== null) {
    const length = Number(declared);

    if (Number.isFinite(length) && length > maxBytes) {
      await request.body?.cancel().catch(() => undefined);

      return { ok: false, bytesRead: 0 };
    }
  }

  if (request.body === null) {
    return { ok: true, bytes: new Uint8Array(0) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  try {
    for (;;) {
      const next = await reader.read();

      if (next.done) break;
      bytesRead += next.value.byteLength;

      if (bytesRead > maxBytes) {
        await reader.cancel().catch(() => undefined);

        return { ok: false, bytesRead };
      }

      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(bytesRead);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, bytes };
}

export async function readBoundedJson(
  request: Request,
  maxBytes: number,
): Promise<
  | { ok: true; value: unknown }
  | { ok: false; reason: "too-large" | "invalid-json" }
> {
  if (request.body === null) {
    return { ok: false, reason: "invalid-json" };
  }

  const body = await readBoundedRequestBody(request, maxBytes);

  if (!body.ok) {
    return { ok: false, reason: "too-large" };
  }

  try {
    return {
      ok: true,
      value: JSON.parse(new TextDecoder().decode(body.bytes)) as unknown,
    };
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
}

export async function readJsonObject(
  request: Request,
): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);

  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? Object.fromEntries(Object.entries(body))
    : {};
}

export function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

export function jsonError(error: string, status: number): Response {
  return Response.json({ error }, { status });
}
