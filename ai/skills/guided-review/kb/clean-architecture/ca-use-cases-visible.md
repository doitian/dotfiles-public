---
id: ca-use-cases-visible
source: "Clean Architecture (Robert C. Martin): use cases, screaming architecture, business rules"
area: architecture
signals: ["business rule inside a controller, resolver, route handler or UI component", "validation or authorization duplicated across entry points", "same operation reachable from API, job and admin with separate code", "handler longer than the service it calls"]
tags: [controllers, resolvers, business-logic, entry-points, duplication]
---

**Idea.** What the system does should be found in one place per use case, apart from how requests reach it. When a
rule lives in a handler, every other way in (a job, an admin tool, a second API) either copies it or skips it. The
copies then drift, and the skipped ones are how checks get bypassed.

**In a diff.** A permission check, a state transition or a calculation written inside a transport handler. A second
entry point for an operation that already exists, with its own version of the rule. A rule enforced in the client
only.

**Ask.** Through how many doors can this operation be reached, and does each one go through this rule?

**Prove it.** Grep for other callers that write the same fields or call the same low-level function. Reach the
operation through each entry point locally and see whether the rule fires.

**Let it go when.** The handler is the only door by design, and the codebase keeps such logic in handlers everywhere.
