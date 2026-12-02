# Stats

Local agent concurrency, token accounting, and model speed analytics stored in SQLite.

- Track active agent counts, 5-minute recorded output throughput, lifetime input/output totals, and pooled estimated model speeds across chats, models, providers, machines, and service tiers.
- Separate chat lifecycle control (`chatRole`) from nested subagent execution (`agentRole`) without double-counting parent counters.
- Export bounded CSV/JSON reports from the Stats panel or inspect live summaries via `omnyo stats summary` and `omnyo stats report`.
