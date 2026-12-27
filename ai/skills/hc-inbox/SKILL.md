---
name: hc-inbox
description: "Send the user questions, review requests or notifications through hc-inbox, only when the user or another agent explicitly asks for it (\"ask me in my inbox\", \"use hc-inbox\"). Also use it to handle incoming inbox messages: a line starting with `\\[hc-inbox]`, or a `msg_…` id to triage, answer or reply to."
---

Keep questions, review requests and notifications in this session unless the user or
another agent explicitly tells you to use hc-inbox. Once told, you may use it for the rest
of that task, including follow-up questions and further review rounds.

An incoming inbox message lets you do what handling it takes: reply in its thread or, if you
are a triage bot, pass it to the user with questions. It doesn't let you start unrelated
messages.

Before your first hc-inbox command in a session, run:

```sh
command -v hc-inbox-cli && hc-inbox-cli --skill
```

- If it prints the guide, read all of it and follow it. Don't guess commands or flags. The
  rules above on when to use the inbox take precedence over the guide.
- If it prints nothing, hc-inbox isn't installed on this machine: ask or report in this
  session as usual, and don't try to install it.
