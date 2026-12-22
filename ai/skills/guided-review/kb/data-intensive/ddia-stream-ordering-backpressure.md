---
id: ddia-stream-ordering-backpressure
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on stream processing and messaging"
area: reliability
signals: ["new topic, queue, channel or subscriber", "consumer assumes messages arrive in order", "producer faster than the consumer", "unbounded in-memory buffer or queue", "failed message retried forever or dropped", "parallel consumers on one stream"]
tags: [messaging, ordering, backpressure, dead-letter, consumers, queues]
---

**Idea.** Messages keep their order only within one partition and one consumer, and adding consumers or retries
reorders them. When producers outrun consumers something must give: a buffer that grows until memory ends, dropped
messages, or pressure back on the producer. A message that always fails blocks or floods the line unless it has
somewhere to go.

**In a diff.** A handler that is only correct if event B never arrives before event A. A queue or array filled faster
than it drains with no bound. A retry policy with no limit and no dead-letter path.

**Ask.** What happens when two events for the same record arrive in the other order? What happens when the consumer is
ten minutes behind?

**Prove it.** Replay two events swapped and check the end state. Stall the consumer in a test and watch what grows.

**Let it go when.** Each message carries the full current state, so the last one applied by version wins and order
doesn't matter.
