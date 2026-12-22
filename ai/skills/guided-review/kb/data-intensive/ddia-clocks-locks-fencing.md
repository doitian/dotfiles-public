---
id: ddia-clocks-locks-fencing
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on clocks, ordering, locks and consensus"
area: reliability
signals: ["Date.now or wall-clock time compared across machines", "last-write-wins by timestamp", "distributed lock, lease or leader flag", "lock with a time to live", "ordering events by created-at", "expiry computed on the client"]
tags: [clocks, timestamps, locks, leases, ordering, leader-election]
---

**Idea.** Clocks on different machines disagree and can jump, so a timestamp can't order events that happened close
together on two of them, and keeping the latest timestamp silently drops writes. A lock held with a timeout can expire
while its holder is paused and still believes it holds it. A lock is safe only if the protected resource rejects the
stale holder, which takes a number that only goes up.

**In a diff.** Conflict resolution or ordering by wall-clock time. A lock taken with an expiry around work that can
outlast it. Two workers that each decide they are the only one.

**Ask.** What happens if the holder pauses for longer than the lease and then carries on? What stops its late write?

**Prove it.** Put a pause longer than the lock's time to live between taking the lock and the write, start a second
worker, and look at the result. Check whether the write carries a version or token the store compares.

**Let it go when.** The lock only avoids duplicate work, and doing it twice is harmless.
