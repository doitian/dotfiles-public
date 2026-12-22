---
id: ddia-partial-failure
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on reliability and the trouble with distributed systems"
area: reliability
signals: ["new network call: HTTP, RPC, queue, cache, third-party API", "await on a remote call with no timeout", "retry loop", "catch that swallows or logs and continues", "new dependency on another service in a request path"]
tags: [timeouts, retries, fault-tolerance, remote-calls, error-handling]
---

**Idea.** Over a network, a call can fail, succeed, or do either without telling you, and a slow answer looks the same
as none. A system is reliable when a fault in one part doesn't become a failure of the whole. Each remote call needs
an answer to three things: how long to wait, whether trying again is safe, and what the caller does without the
answer.

**In a diff.** A remote call added to a hot path with the library's default timeout or none. A retry around something
that isn't safe to repeat. An error path that leaves the user's request hanging, or half-finished work behind.

**Ask.** What does the user see when this dependency is slow for a minute, or down for an hour? Is the retry safe if
the first attempt actually went through?

**Prove it.** Inject a delay and then a throw at the call site and run the path. Read the client's default timeout in
its source or config instead of assuming one.

**Let it go when.** The call is in an offline job that is retried as a whole and is safe to run twice.
