---
id: ddia-hot-keys-sharding
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on sharding"
area: performance
signals: ["new partition, shard or routing key", "per-tenant or per-user key on a queue, cache or lock", "query without the partition key", "one global document, row or key every request updates", "aggregate across all tenants"]
tags: [partitioning, hot-key, skew, multi-tenant, scatter-gather, contention]
---

**Idea.** Splitting data by a key spreads load only if the load is spread across keys. One very large tenant or one
very popular item puts most of the work on one partition, and a query that lacks the key must ask all of them. A
single record that every request updates is the same problem at size one.

**In a diff.** A key chosen for convenience with a very uneven distribution. A new query that can't use the partition
key. A global counter, settings document or lock in a hot path.

**Ask.** How uneven is this key in real data: what share of the load is the largest one? Does every hot query include
it?

**Prove it.** Get the distribution of the key from a local or sampled dataset. Run the hot path concurrently against
one key and watch contention.

**Let it go when.** The data set is small and single-node, and nothing in the design spreads it.
