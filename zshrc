if [[ "$-" != *i* ]]; then return 0; fi

ZSH_CACHE_DIR="$HOME/.zcompcache"
ZSH="$HOME/.dotfiles/repos/public/zsh"
MAGIC_ENTER_GIT_COMMAND=" g st ."
MAGIC_ENTER_OTHER_COMMAND=" l"

fpath=("$ZSH/functions" $fpath)

# Figure out the SHORT hostname
if [[ "$OSTYPE" = darwin* ]]; then
  # OS X's $HOST changes with dhcp, etc. Use ComputerName if possible.
  SHORT_HOST=$(scutil --get ComputerName 2>/dev/null) || SHORT_HOST=${HOST/.*/}
else
  SHORT_HOST=${HOST/.*/}
fi
ZSH_COMPDUMP="$HOME/.zcompdump-${SHORT_HOST}-${ZSH_VERSION}"

autoload -U compaudit compinit
# Glob qualifiers are ignored inside [[ ]], so test staleness via an array glob.
_zcompdump_stale=("$ZSH_COMPDUMP"(N.mh+24))
# Check for new local completions immediately, and other changes daily.
if (( $#_zcompdump_stale )) || [[ "$ZSH/functions" -nt "$ZSH_COMPDUMP" ]]; then
  compinit -i -d "${ZSH_COMPDUMP}"
  touch "${ZSH_COMPDUMP}"
else
  compinit -C -i -d "${ZSH_COMPDUMP}"
fi
unset _zcompdump_stale
