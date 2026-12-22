---
id: ddia-tail-latency
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on nonfunctional requirements (load, percentiles)"
area: performance
signals: ["loop that awaits a query or request per item", "fan-out to many backends per request", "Promise.all over an unbounded list", "new work on every request", "list endpoint without a limit", "benchmark or test with a tiny fixture"]
tags: [n-plus-one, fan-out, percentiles, pagination, unbounded]
---

**Idea.** Load is described by the numbers that drive cost for this system (rows per tenant, followers per user, items
per request), and performance by percentiles, not the average. When one request waits for many calls, the slowest of
them sets its speed, so the tail is what most users feel. Code that is fine at the fixture's size can be the outage at
the largest customer's.

**In a diff.** A query or call inside a loop. Work proportional to something with no upper bound. A fan-out whose
width grows with data. Evidence of speed measured on ten rows.

**Ask.** What is the largest real value of the thing this loops over, and what does the request cost there? Which
percentile was measured?

**Prove it.** Count queries for one request with query logging on, at two sizes: growth with size is the proof. Seed a
local dataset at the largest real size and time it.

**Let it go when.** The size is bounded by the product (a fixed enum, a page of twenty) and the bound is enforced in
code.
