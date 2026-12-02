# Task Manager

See per-chat CPU and memory usage and stop background processes left running after chats finish.

- Attributes macOS agent, helper, and leftover workload processes to the chat thread that launched them.
- Surfaces live machine CPU, GPU, and memory totals alongside per-chat resource usage in the sidebar and Task Manager panel.
- Automatically stops orphaned workloads once a chat is archived or idle past the configured threshold, while respecting pinned processes.
- Manage kept processes, manual sweeps, and Cua guest runtime checks from the UI or `omnyo leftover-processes` CLI.
