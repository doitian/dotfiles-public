---
id: ddia-personal-data
source: "Designing Data-Intensive Applications, 2nd edition (Kleppmann, Riccomini): on doing the right thing with data"
area: security
signals: ["new field holding personal or sensitive data", "user data added to logs, analytics, events, exports or prompts sent to an AI model", "data copied to a new store or third party", "retention or deletion path not updated for a new copy", "data used for a purpose beyond the one it was collected for"]
tags: [privacy, pii, logging, retention, data-minimization, third-party]
---

**Idea.** Every copy of personal data is something that can leak, that must be found when a person asks for deletion,
and that someone will later want to use for something else. Collect and keep the least that serves the purpose, and
know for each copy who can read it and when it goes away.

**In a diff.** An identifier, contact detail, free text or token written to a log line, an analytics event or a third
party's API. A new store that the deletion and export paths don't know about. Sensitive values kept after they have
served their purpose.

**Ask.** Who can read this new copy, how long does it live, and does the delete-my-data path reach it?

**Prove it.** Run the path locally and grep the logs and outgoing requests for the value. Find the deletion and export
code and check the new store is in it.

**Let it go when.** The value is already public in the product and no new audience or retention is created.
