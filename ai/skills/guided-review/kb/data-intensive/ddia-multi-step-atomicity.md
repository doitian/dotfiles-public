---
id: ddia-multi-step-atomicity
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on transactions (atomicity)"
area: data
signals: ["several writes in one operation without a transaction", "write to two collections or tables", "loop of updates that can stop midway", "error handler after a partial write", "cleanup or rollback code written by hand"]
tags: [atomicity, partial-write, transactions, error-handling, consistency]
---

**Idea.** When an operation is several writes, a failure between them leaves the first ones in place. Without a
transaction, someone has to say what state that is, who notices it and what repairs it. Hand-written rollback fails in
the same conditions that caused the first failure.

**In a diff.** Two or more writes that must agree, outside a transaction. A catch block that tries to undo earlier
writes. A batch loop with no record of how far it got.

**Ask.** If the process dies after the first write, what do users see, and what puts it right?

**Prove it.** Inject a throw between the writes and run it. Then run the operation again on that half-written state
and see whether it recovers or makes it worse.

**Let it go when.** The steps are ordered so every intermediate state is valid and the operation can simply be run
again.
