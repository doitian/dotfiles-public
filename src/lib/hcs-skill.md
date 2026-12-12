---
name: hcs
description: Run one shell command in several herdr-core shells at once. Use when the same command must run here and on other connected machines, or when you keep sending to a stable set of shells (a build, a deploy, a git pull), instead of starting one `hc run` per machine.
---

`hcs` types the same line into a plain shell on each chosen machine and presses
Enter. The shells stay alive between sends and carry the label `hcs=<group>`,
so the next `hcs send` reaches the same shells. For a single terminal, for
interactive programs, or to read what a shell printed, use `hc` directly.

## Workflow

```sh
hcs new                 # a shell here and on every connected machine
hcs ls                  # the group's live shells: address, machine, folder
hcs send "git pull"     # the same line into every shell
hcs close               # close the panes, then end the shells
```

`new` refuses a group that still has recorded shells; run `hcs close` first. If
`close` reports failures, run it again: it remembers what is left.

The group is `$HC_TERMINAL_ID`, else `default`, so commands from the same
terminal act on the shells started there. `--group NAME` overrides it.

## Options

```sh
hcs new  [--on local,d7l] [--on '!wsl'] [--no-notify] [--open]
         [--group NAME] [--pwd PATH|MACHINE=PATH]
hcs open  [--group NAME]
hcs close [--group NAME]
hcs ls    [--group NAME]
hcs send  [--group NAME] [--no-notes] [--] <command...>
hcs send  [--group NAME] [--no-notes] < commands
```

- `--on` picks machines, comma separated and repeatable; `!NAME` leaves one
  out, so `--on '!local'` means every connected machine but this computer.
  Quote `!` in bash and zsh, where it starts a history expansion. Default:
  `local` plus every connected machine from `hc machine ls`.
- `--pwd` sets the folder, repeatable: `PATH` for every machine,
  `MACHINE=PATH` for one. A folder inside this computer's home becomes the
  same folder inside each machine's home. Default: the current folder.
- `--open` shows each shell in a pane right of this terminal, stacked with
  equal heights, each pane named `[hcs] ` plus its machine; `hcs open` does the
  same later.
- `--no-notify` (with `new`) stops hc from typing notes about these shells
  into this terminal.
- `--no-notes` (with `send`) unsets `$HC_TERMINAL_ID` for the send, so hc
  pastes the text as a person would, without its `<hc ...>` note wrapper.

## Sending

```sh
hcs send "git pull"
hcs send -- "echo $PATH"                     # -- keeps option-looking text as text
hcs send "cd app" && hcs send "bun install"
printf '%s\n' "cd app" "git pull" | hcs send
```

Arguments are joined with spaces. Without a command, `hcs send` reads stdin and
types each non-blank line as it arrives, looking the group's shells up again
before every line, so a shell that vanishes mid-run is skipped and reported.
A line that starts with `<hc ` is a note a child terminal sends to its own
parent rather than a command, so the interactive mode ignores it.

Each send is one pasted line plus Enter: it does not wait for the command and
cannot drive a full-screen program. A line goes to the group's shells in
parallel, at most as many at once as there are CPU cores (4 when the count is
unknown; the `HCS_SEND_SLOTS` environment variable sets the number instead).
Exit status is nonzero when a send failed or a line found no shells in the
group.

## Reading results

```sh
hcs ls                   # the group's shell addresses
hc read --lines 40 t7    # what a shell printed
hc wait t7               # until that shell stops working or exits
```

A pane can attach only shells on its own machine, so when this terminal is on
a remote machine, `hcs open` shows only that machine's shells.
