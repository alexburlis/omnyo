const localFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(
    input instanceof Request ? input.url : input,
    location.href,
  );

  if (
    url.origin !== location.origin ||
    url.pathname.startsWith("/api/") ||
    (init?.method ?? (input instanceof Request ? input.method : "GET")) !==
      "GET"
  ) {
    return Response.json(
      {
        error: {
          code: "sample_only",
          message: "This action is unavailable in the design preview.",
        },
      },
      { status: 501 },
    );
  }

  return localFetch(input, init);
};

void import("./current-app");
