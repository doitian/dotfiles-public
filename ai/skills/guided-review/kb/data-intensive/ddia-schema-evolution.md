---
id: ddia-schema-evolution
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on encoding and evolution"
area: data
signals: ["field added, removed, renamed or retyped in a stored record, API, event or message", "new enum value", "required field added", "persisted query, cache key or serialized format changed", "migration in the same PR as the code that needs it", "client and server changed together"]
tags: [compatibility, rolling-deploy, rollback, migration, enum, api-contract]
---

**Idea.** Old and new code run at the same time: during a rolling deploy, after a rollback, in mobile apps and in
caches. So new code must read old data, and old code must survive new data. Old code that reads a record and writes it
back can also drop fields it doesn't know. Data outlives the code that wrote it.

**In a diff.** A field or enum value that old readers will meet and not understand. A removal or rename done in one
step. A change that works only if server, client and data flip at the same instant.

**Ask.** What happens while both versions run? What does the previous release do with a record written by this one,
and can this release be rolled back after it has written data?

**Prove it.** Write a record with the new code and read it with the base commit's code, then the reverse. For an API,
run the project's schema-compatibility check or diff the schema, and find clients that are released on their own
schedule.

**Let it go when.** The data is rebuilt from scratch on deploy and nothing else reads it.
