---
id: ddia-idempotent-retries
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on stream processing and end-to-end correctness"
area: reliability
signals: ["queue consumer, webhook handler, cron or background job", "retry on failure", "message acknowledged before or after the work", "payment, email, notification or external side effect", "client can resubmit the request"]
tags: [idempotence, at-least-once, deduplication, jobs, webhooks, exactly-once]
---

**Idea.** Delivery is at least once almost everywhere: a queue redelivers, a client retries, a job restarts. Doing the
work exactly once means making a repeat harmless, with a key that identifies the operation from end to end and a check
that it was already done. Deduplication inside one hop doesn't protect the whole path.

**In a diff.** A handler with a side effect and no record that it ran. An acknowledgment sent before the work finishes
(lost on a crash) or long after (repeated on a timeout). A retry around a call that charges, sends or increments.

**Ask.** What happens when this exact message or request arrives twice? What identifies it as the same one?

**Prove it.** Deliver the same message twice in a test and count the side effects. Kill the handler between the side
effect and the acknowledgment and replay.

**Let it go when.** The operation is naturally idempotent (set a field to a value) and has no outside effect.
