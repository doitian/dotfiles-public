---
id: ddia-index-matches-query
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on storage and retrieval"
area: performance
signals: ["new query filter or sort", "new index or removed index", "query on a field without an index", "regex, negation or $ne filter", "sort on a different field than the filter", "skip/offset pagination on a large collection"]
tags: [indexes, query-plan, full-scan, sort, pagination]
---

**Idea.** An index makes the reads it matches fast and every write slower, and only the queries shaped like the index
use it. Column order, the sort, range and negation conditions all decide whether a query walks an index or the whole
table. Each new index is paid for on every insert and update.

**In a diff.** A filter or sort changed with no change to indexes. A negative or pattern condition added to an indexed
query. A new index with no query that needs it, or one that duplicates a prefix of another.

**Ask.** Which index serves this query at the largest tenant, and how many rows does it examine to return a page?

**Prove it.** Run the query's explain plan on a local database with realistic volume and skew: read the index chosen
and rows examined, not the time. Compare with the plan on the base commit.

**Let it go when.** The table is small and bounded by design, such as a per-tenant settings list.
