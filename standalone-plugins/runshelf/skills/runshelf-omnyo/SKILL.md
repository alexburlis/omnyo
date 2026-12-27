---
name: runshelf-omnyo
description: Route RunShelf browser commands across connected Omnyo machines, keep task-owned leases renewed, and clean up temporary sessions on task completion.
---

# RunShelf (Cross-Machine Routing)

Use `omnyo runshelf` when managing RunShelf browser sessions across connected Omnyo machines.

- `omnyo runshelf up chromium --name <name> --machine <host-id-or-name> [--url <url>] [--browser-profile <name>] [--keep] --json`
- `omnyo runshelf navigate|snapshot|click|type|eval|inspect|promote|stop|release <session> --json`
- `omnyo runshelf finish --json`
- `omnyo runshelf reconcile --json`

RunShelf stays standalone and machine-local; Omnyo stores only the ownership reference (`machineId`, `sessionId`, `taskId`, `actorId`, `ownershipEpoch`, `retentionPolicy`). When the hosting machine is offline, never recreate a replacement browser on another machine.
