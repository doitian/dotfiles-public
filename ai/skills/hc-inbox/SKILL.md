---
name: hc-inbox
description: "Use hc-inbox (its CLI is hc-inbox-cli) to reach the user outside this session: ask them a question and wait for the answer, request a review of your work, or just send a notification. Use when you need the user's input or attention while they may not be watching this terminal, when you are handed an inbox message to triage or reply to, or when a message you receive starts with `\\[hc-inbox]`."
---

First check that the CLI is installed:

```sh
command -v hc-inbox-cli
```

If it prints nothing, hc-inbox isn't available on this machine: ask your question or
report in this session as usual, and don't try to install it.

If it exists, run `hc-inbox-cli --skill` and follow it. It covers publishing
notifications, asking questions, requesting reviews and waiting for answers.
