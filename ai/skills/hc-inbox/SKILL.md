---
name: hc-inbox
description: "Use hc-inbox to send the user questions, review requests, or notifications only when the user or another agent explicitly tells you to use hc-inbox. Also use it to triage or reply to incoming inbox messages, including those starting with `\\[hc-inbox]`."
---

Keep questions, review requests, and notifications in this session unless the
user or another agent explicitly tells you to use hc-inbox. Receiving an inbox
message lets you reply to it, not initiate new outreach.

Before using hc-inbox, check that the CLI is installed:

```sh
command -v hc-inbox-cli
```

If it prints nothing, hc-inbox isn't available on this machine: ask your question or
report in this session as usual, and don't try to install it.

If it exists, run `hc-inbox-cli --skill` and follow it. It covers publishing
notifications, asking questions, requesting reviews and waiting for answers.
