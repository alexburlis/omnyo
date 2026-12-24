# Voice Mode

Install **Voice Mode** from Omnyo Official. With Account Pooler enabled and Codex accounts configured, calls use the pool’s subscription allowance. Install Codex on the coordinator. If an account hits a usage limit during setup, Voice Mode tries the next eligible account. If none qualify, the call stops. With pooling off or no Codex accounts enabled, sign in to Codex on the primary machine with the workspace owner’s ChatGPT account. Voice Mode uses the Codex app-server WebRTC interface, verified with Codex CLI 0.177.4.

While Omnyo is focused, press **⌘⇧H** on Mac or **Ctrl+Shift+H** on Windows and Linux. You can also choose **Voice Mode** in the sidebar footer or command palette. Allow microphone access when prompted. The call indicator stays visible while you navigate. Press the shortcut again or choose **End call** to release the microphone.

Microphone audio goes to OpenAI for the duration of the call. Each call opens a separate, ephemeral Codex conversation. The plugin requires a ChatGPT sign-in and the workspace owner's app session. It does not configure API billing or record audio.
