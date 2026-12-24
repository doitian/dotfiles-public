# Oh My Pi (`omp`)

```sh
id=$(agent-berth new --wait omp --auto-approve --model anthropic/claude-opus-4-6 \
  "Fix the failing test in src/parser.rs and run cargo test, then report the result with agent-berth reply.")
```

- Trailing arguments are initial messages; the session stays interactive.
  Never add `-p`/`--print`, which exits when done and closes the pane. Use
  `--` before a prompt that starts with a dash.
- `--auto-approve` (alias `--yolo`) approves every tool call. For finer
  control use `--approval-mode` (`always-ask`, `always-ask-cached`, `write`,
  `yolo`); modes that ask leave the delegate `waiting` until answered with
  `agent-berth attach "$id"`.
- `--model` takes `provider/id`, a bare model id or pattern, or a role alias,
  optionally with a thinking level suffix (`sonnet:high`), or pass
  `--thinking <level>` separately (`--provider <name>` narrows a bare id).
  Role models can also be overridden per launch with `--smol`, `--slow`, and
  `--plan`, or `--preset <name>` for a saved model preset.

## Listing models

```sh
omp models                  # every available chat model
omp models anthropic        # filter by provider
omp models find sonnet      # substring search
```
