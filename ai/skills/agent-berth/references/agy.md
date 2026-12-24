# Antigravity CLI (`agy`)

```sh
id=$(agent-berth new --wait agy --no-server --dangerously-skip-permissions --model gemini-4-carbon-high \
  -i "Fix the failing test in src/parser.rs and run cargo test, then report the result with agent-berth reply.")
```

- `-i`/`--prompt-interactive` runs the initial prompt and keeps the session
  interactive. Never use `-p`/`--print`/`--prompt`, which exits after one
  turn and closes the pane.
- `--no-server` keeps the language server inside the pane's `agy` process
  instead of attaching to a shared local server, so the pane owns the session
  process and `AGENT_BERTH_DELEGATOR` reaches its hooks.
- `--dangerously-skip-permissions` approves every tool call and skips the
  folder trust dialog. Milder execution modes (`--mode auto`,
  `--mode accept-edits`, `--mode plan`) keep sandbox/permission prompts when
  an action crosses a boundary; answer a blocked prompt by attaching to the
  session.
- `--model` selects a model id; `--effort` sets reasoning effort
  (`none`, `low`, `medium`, `high`, `xhigh`, `max`).

## Listing models

```sh
agy models
```
