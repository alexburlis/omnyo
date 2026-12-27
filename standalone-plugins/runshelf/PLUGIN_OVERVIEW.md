Routes RunShelf browser sessions across connected Omnyo machines while keeping RunShelf standalone and machine-local.

- Tracks task ownership (`machineId`, `sessionId`, `taskId`, `actorId`, `ownershipEpoch`, `retentionPolicy`) in plugin storage without moving browsers or syncing profiles.
- Renews leases for active tasks and open waits, preserves references when a host disconnects, reconciles ownership on reconnect, and delivers queued cleanup when a task finishes.
- Leaves persistent sessions, saved browser profiles, and human handoffs untouched.
