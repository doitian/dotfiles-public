---
id: ddia-dual-writes
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on derived data, change capture and streams"
area: data
signals: ["write to the database and also to a search index, cache, queue or another service", "event published before or after a database commit", "webhook or email sent inside a transaction", "second system updated in a try block", "reindex or sync call next to a save"]
tags: [dual-write, outbox, derived-data, search-index, events, cache-invalidation]
---

**Idea.** Writing the same fact to two systems, one after the other, lets them disagree for good: either write can
fail alone, and two writers can reach the two systems in different orders. One system should be the source, and the
others derived from its log of changes, so they can be caught up and rebuilt.

**In a diff.** A save followed by a publish, an index call or a cache write. An event sent before the transaction
commits (consumers see something that never happened) or after it (the event can be lost).

**Ask.** If the second write fails, what notices, and how do the two systems meet again? Can the derived copy be
rebuilt from the source?

**Prove it.** Inject a failure after the first write and look at both systems. Look for the reconcile job, outbox
table or reindex command that would repair the gap, and run it.

**Let it go when.** The second system is best-effort by design, such as a metric, and nothing reads it as truth.
