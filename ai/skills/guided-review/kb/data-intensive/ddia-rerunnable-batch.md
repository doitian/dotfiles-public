---
id: ddia-rerunnable-batch
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on batch processing"
area: data
signals: ["migration, backfill or one-off script", "job that updates many records", "script with no dry-run or resume", "job that sends notifications or calls external systems per record", "in-place rewrite of existing data"]
tags: [backfill, migration, batch, resumable, dry-run, idempotence]
---

**Idea.** A batch job is safe when it can be stopped and run again: its input isn't changed under it, a record already
done is recognized, and its effects stay inside the data it owns until the end. A job that rewrites in place with
outside effects per record can be neither retried nor undone.

**In a diff.** A loop over all records with no checkpoint, no batch size and no way to tell done from not done. A
change that destroys the old value. Mail or webhooks sent from inside the loop. No estimate of how long it runs at
production size.

**Ask.** If it fails at record 500,000, what state is the data in and what does a second run do? How do you undo it?

**Prove it.** Run it on a local copy, kill it midway, run it again, and compare with a clean single run. Run it twice
from the start: the second run should change nothing.

**Let it go when.** It touches a handful of records, and a backup or the old value kept beside the new one makes undo
trivial.
