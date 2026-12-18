if [[ -z "${SSH_AUTH_SOCK:-}" || "$SSH_AUTH_SOCK" == /var/run/com.apple.launchd.* ]] && [[ -S "$HOME/.gnupg/S.gpg-agent.ssh" ]]; then
  export SSH_AUTH_SOCK="$HOME/.gnupg/S.gpg-agent.ssh"
fi

# Outside the guard: shells started by tmux or nested shells inherit the first shell's tty.
if [[ "$OSTYPE" == "linux"* && -z "${DISPLAY:-}" && -z "${WAYLAND_DISPLAY:-}" ]]; then
  if [[ -n "${TTY:-}" ]]; then
    export GPG_TTY="$TTY"
  elif [[ -n "${BASH_VERSION:-}" ]] && __gpg_tty="$(tty 2>/dev/null)"; then
    export GPG_TTY="$__gpg_tty"
  fi
  unset __gpg_tty
fi
if [[ "${SHELL_ENV_LOADED:-}" ]]; then
  if [[ -n "${BASH_VERSION:-}" && -f "$HOME/.bashrc" ]]; then
    . "$HOME/.bashrc"
  fi
  return
fi
export SHELL_ENV_LOADED=1
: "${PATH:=/bin:/usr/bin:/usr/local/bin}"
export REMEMBER_PATH="${REMEMBER_PATH:-$PATH}"
[ -z "$HOME" ] && HOME="$(cd ~ && pwd)"

# path
export GOPATH="$HOME/codebase/gopath"
PATH_SECTION_A="$HOME/.dotfiles/repos/public/dist:$HOME/bin"
if [[ "$OSTYPE" == "darwin"* ]]; then
  MBX_BIN="$HOME/Library/Application Support/mbx/bin:/opt/homebrew/opt/rustup/bin"
else
  MBX_BIN="$HOME/.local/share/mbx/bin"
fi
PATH_SECTION_B="$MBX_BIN:$GOPATH/bin:$HOME/.cargo/bin:$HOME/.local/bin:$HOME/.bun/bin:$HOME/.local/share/nvim/mason/bin"
HOMEBREW_PREFIX=/home/linuxbrew/.linuxbrew
if [[ "$OSTYPE" == "linux"* && -O "$HOMEBREW_PREFIX/bin/brew" ]]; then
  export HOMEBREW_CELLAR="$HOMEBREW_PREFIX/Cellar"
  export HOMEBREW_REPOSITORY="$HOMEBREW_PREFIX/Homebrew"
  export HOMEBREW_NO_BOTTLE_SOURCE_FALLBACK=1
  export HOMEBREW_AUTO_UPDATE_SECS=86400

  PATH_SECTION_A="$PATH_SECTION_A:$HOMEBREW_PREFIX/bin:$HOMEBREW_PREFIX/sbin"
fi
unset HOMEBREW_PREFIX
if [ -z "${WSL_DISTRO_NAME:-}" ]; then
  export PATH="$PATH_SECTION_A:$REMEMBER_PATH:$PATH_SECTION_B"
else
  export PATH="$PATH_SECTION_A:/bin:/usr/bin:/usr/local/bin:$PATH_SECTION_B:$REMEMBER_PATH"
fi
unset PATH_SECTION_A MBX_BIN
unset PATH_SECTION_B

# lang
export LANG=en_US.UTF-8
export LC_CTYPE=$LANG

# ulimit
if [ -f /usr/bin/mdfind ]; then
  ulimit -n 200000 &>/dev/null
  ulimit -u 2048 &>/dev/null
fi

# theme
export LESS='--RAW-CONTROL-CHARS --quiet --HILITE-UNREAD --ignore-case --long-prompt --no-init'

# also edit tmux.*.conf set-background
if [[ -z "${TERM_BACKGROUND-}" && "$TERM_PROGRAM" == Apple_Terminal ]]; then
  TERM_BACKGROUND="$(defaults read -g AppleInterfaceStyle 2>/dev/null | tr 'A-Z' 'a-z')"
  apple_terminal_appearance
fi
export TERM_BACKGROUND="${TERM_BACKGROUND:-light}"
export FZF_DEFAULT_OPTS="--prompt='❯ ' --color light"
export BAT_THEME='OneHalfLight'
if [ "$TERM_BACKGROUND" = dark ]; then
  export FZF_DEFAULT_OPTS="--prompt='❯ '"
  export BAT_THEME='OneHalfDark'
  export LG_CONFIG_FILE="$HOME/.config/lazygit/config.yml,$HOME/.config/lazygit/config-dark.yml"
fi

if [[ "$COLORTERM" =~ ^(truecolor|24bit)$ ]]; then
  export LAZY=1
fi

# tools
export __VIM_PROGRAM__="$HOME/bin/nvim"
export EDITOR="$__VIM_PROGRAM__"
export FCEDIT="$EDITOR"
export VISUAL="$EDITOR"
export ALTERNATE_EDITOR="$EDITOR"
export PAGER="${PAGER:=less}"

export OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1

# This file is also ~/.bash_profile, and bash login shells don't read .bashrc on their own.
if [[ -n "${BASH_VERSION:-}" && -f "$HOME/.bashrc" ]]; then
  . "$HOME/.bashrc"
fi
