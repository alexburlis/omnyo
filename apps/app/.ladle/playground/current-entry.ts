import "./sample-network";

const transcript = document.getElementById("sample-transcript");

const root = document.getElementById("root");

if (transcript && root) {
  // INVARIANT: Wait through the empty initial commit and lazy route skeletons. A split error must also be reachable.
  const observer = new MutationObserver(() => {
    if (
      !root.querySelector('[data-message-column], [role="alert"]:not(:empty)')
    )
      return;
    observer.disconnect();
    transcript.remove();
  });

  observer.observe(root, { subtree: true, childList: true });
}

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
