import "./sample-network";

const transcript = document.getElementById("sample-transcript");

const root = document.getElementById("root");

void import("./current-app")
  .then(({ mountCurrentApp }) => mountCurrentApp())
  .catch((error: unknown) => {
    const status =
      transcript?.querySelector("footer") ??
      root?.querySelector('[role="status"]');

    if (status)
      status.textContent = "Couldn’t load the sample app. Reload to try again.";
    throw error;
  });
