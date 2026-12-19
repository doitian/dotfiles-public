# Workers without hc-inbox

A worker that can't use hc-inbox asks the user through its **user terminal**, following the
`.git/herdr-flow/<slug>.user-terminal.md` that `launch` wrote for it. The user terminal is the one passed with
`--user-terminal` at launch, or you when none was.

- **Another terminal is the user terminal** (a command center): the worker reports **Waiting on the user** to you
  and the decision once it has it. Handle it as in step 4 of SKILL.md.
- **You are the user terminal**: the worker sends you `<slug>: Need user action: <question>`. Get the user's answer
  and reply directly to the sending terminal: `hc send <worker-id> "<slug>: User decision: <answer>"`. Pause the item
  until you have replied.

In a custom first message (`--message-file`), use `{{USER_TERMINAL}}` for the user terminal and `{{USER_FALLBACK}}`
for the path of that file.
