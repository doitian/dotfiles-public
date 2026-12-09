#!/usr/bin/env bash
# Run as the desktop user; sudo is used only for the firewall and linger.
set -euo pipefail
vnc_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
disable_linger=false
case "${1:-}" in
    '') ;;
    --disable-linger) disable_linger=true ;;
    *) echo "Usage: $0 [--disable-linger]" >&2; exit 1 ;;
esac
if (( $# > 1 )); then
    echo "Usage: $0 [--disable-linger]" >&2
    exit 1
fi
if (( EUID == 0 )); then
    echo 'Run this script as your desktop user, without sudo.' >&2
    exit 1
fi
user="$(id -un)"

config_link="$HOME/.config/icewm-vnc"
service_file="$HOME/.config/systemd/user/ipad-vnc.service"
legacy_service_link="$(dirname "$vnc_dir")/default/.config/systemd/user/ipad-vnc.service"
problems=0
skip_unit=false

if systemctl --user show-environment >/dev/null 2>&1; then
    systemctl --user disable --now ipad-vnc.service 2>/dev/null ||
        systemctl --user stop ipad-vnc.service 2>/dev/null || true
    if systemctl --user is-active --quiet ipad-vnc.service; then
        echo 'ipad-vnc.service is still active; leaving its unit file in place.' >&2
        problems=1
        skip_unit=true
    fi
else
    echo 'Cannot reach the systemd user manager; leaving the unit file in place.' >&2
    problems=1
    skip_unit=true
fi

if ! "$skip_unit"; then
    if [[ -L "$service_file" ]]; then
        current="$(readlink -m "$service_file")"
        if [[ "$current" == "$vnc_dir/ipad-vnc.service" || "$current" == "$legacy_service_link" ]]; then
            rm -f "$service_file"
        else
            printf 'Leaving an unrelated unit link in place: %s\n' "$service_file" >&2
            problems=1
        fi
    elif [[ -e "$service_file" ]]; then
        rm -f "$service_file" "$service_file.bak"
    fi
    wants_link="$HOME/.config/systemd/user/default.target.wants/ipad-vnc.service"
    if [[ -L "$wants_link" ]]; then
        wants_target="$(readlink -m "$wants_link")"
        if [[ "$wants_target" == "$service_file" || "$wants_target" == "$vnc_dir/ipad-vnc.service" ||
            "$wants_target" == "$legacy_service_link" || ! -e "$wants_target" ]]; then
            rm -f "$wants_link"
        fi
    fi
    systemctl --user daemon-reload
    systemctl --user reset-failed ipad-vnc.service 2>/dev/null || true
fi

if [[ -L "$config_link" ]]; then
    current="$(readlink -m "$config_link")"
    if [[ "$current" == "$vnc_dir/icewm-vnc" ]]; then
        rm -f "$config_link"
    else
        printf 'Leaving an unrelated IceWM link in place: %s\n' "$config_link" >&2
        problems=1
    fi
elif [[ -e "$config_link" ]]; then
    printf 'Leaving the existing IceWM configuration directory in place: %s\n' "$config_link" >&2
    problems=1
fi

if ! ufw_rules="$(sudo ufw show added 2>/dev/null)"; then
    echo 'Could not read the firewall state; leaving it unchanged.' >&2
    problems=1
elif grep -q 'iPad VNC LAN' <<<"$ufw_rules"; then
    echo 'Removing the iPad VNC firewall rule.'
    if ! sudo ufw delete allow in on wlan0 from 10.31.0.0/16 to any port 5901 proto tcp comment 'iPad VNC LAN'; then
        echo 'Failed to delete the iPad VNC firewall rule.' >&2
        problems=1
    else
        remaining="$(sudo ufw show added 2>/dev/null || true)"
        if grep -q 'iPad VNC LAN' <<<"$remaining"; then
            echo 'The iPad VNC firewall rule is still present after deletion.' >&2
            problems=1
        fi
    fi
else
    echo 'No iPad VNC LAN rule found; leaving the firewall unchanged.'
fi

if "$disable_linger"; then
    if ! sudo loginctl disable-linger "$user"; then
        echo 'Failed to disable linger.' >&2
        problems=1
    fi
else
    echo 'Linger stays enabled because other user services may rely on it; pass --disable-linger to remove it.'
fi

if (( problems )); then
    echo 'Teardown finished with warnings; see the messages above.'
else
    echo 'The unit copy, IceWM link, service registration, and firewall rule are removed.'
fi
echo 'Packages, ~/.config/tigervnc/passwd, and tmux sessions are kept.'
exit "$problems"