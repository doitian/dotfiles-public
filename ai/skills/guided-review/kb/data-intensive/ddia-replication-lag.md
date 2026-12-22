---
id: ddia-replication-lag
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on replication"
area: data
signals: ["read after write in the same flow", "read moved to a replica, secondary or cache", "cache added in front of a read", "search index read after a database write", "redirect to a page that lists what was just saved"]
tags: [read-your-writes, stale-read, cache, replica, eventual-consistency]
---

**Idea.** A copy of data is behind its source by some delay, whether the copy is a replica, a cache or a search index.
A user who writes and then reads from the copy may not see their own change, and two reads may go backward in time.
The fix is to decide which reads must be fresh and send those to the source.

**In a diff.** A write followed by a read that goes through a cache, a secondary or an index. A new cache with a time
to live and no invalidation on write. Tests that pass because the test database has no lag.

**Ask.** After a user saves, where does the next read come from, and how stale can it be? Who is hurt by a stale
answer here?

**Prove it.** Trace the read path and name the store it hits. Delay or disable the invalidation locally and run the
write-then-read flow.

**Let it go when.** Staleness is bounded, shown to the user as such, and nobody acts on the stale value.
