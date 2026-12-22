---
id: ddia-lost-update-write-skew
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on transactions (weak isolation)"
area: data
signals: ["read a value, compute, then write it back", "check then act: find, test a condition, insert or update", "counter, balance, quota or inventory update", "uniqueness checked in code instead of by a constraint", "two requests can run this at once"]
tags: [race-condition, concurrency, transactions, isolation, unique-constraint, atomic-update]
---

**Idea.** Most databases run by default at an isolation level that lets two transactions read the same state and both
write. A read-modify-write loses one of the updates. A check followed by a write can let two requests both pass the
check, even when they write different rows. The cure is an atomic operation, a constraint, a lock on what was read, or
a compare-and-set, not hoping requests don't overlap.

**In a diff.** A value read into memory, changed and saved. An existence or limit check followed by an insert. A
double submit or a retry arriving while the first request is still running.

**Ask.** What happens if this runs twice at the same moment for the same record? What makes the second one fail or
wait?

**Prove it.** Run the operation concurrently in a test (two calls started together, or a probe that pauses between the
read and the write) and check the end state. Look for the unique index or atomic operator that would make the race
harmless.

**Let it go when.** A unique constraint or atomic update already enforces it, or the path is provably single-writer.
