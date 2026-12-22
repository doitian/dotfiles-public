---
id: ca-humble-object
source: "Clean Architecture (Robert C. Martin): humble objects and the test boundary"
area: maintainability
signals: ["logic added to hard-to-test code: UI component, handler, cron entry, migration script", "test asserts on mocks rather than results", "test mirrors the implementation line by line", "new behavior with no test or with a snapshot only", "test needs real time, network or random"]
tags: [testing, testability, mocks, fragile-tests]
---

**Idea.** Split what is hard to test from what is easy, and keep the hard part too simple to be wrong. Tests are part
of the system: when they are bound to the structure of the code rather than its behavior, every refactor breaks them,
and they stop being believed.

**In a diff.** Branching logic inside a component, handler or script that can only run end to end. Tests that pass by
asserting a mock was called. A changed behavior whose tests did not change.

**Ask.** If this line were wrong, which test would fail? Could the decision be a pure function the hard part just
calls?

**Prove it.** Break the changed line and run the tests: nothing failing is the proof. Check whether the test would
survive renaming a private function.

**Let it go when.** The code is glue with no decisions in it, and an end-to-end test already covers the path.
