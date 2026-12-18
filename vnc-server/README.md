# iPad LAN desktop

TigerVNC runs a separate IceWM X11 desktop with a Start menu and clickable
window buttons, so navigation does not depend on iPad keyboard shortcuts.
The local Niri desktop continues to run independently. The server uses display
`:1`, TCP port `5901`, and a default 1600×1200 desktop matching the iPad's 4:3 layout.
Viewers can request another resolution. After all viewers disconnect, the desktop
returns to the iPad size without closing applications. The user service starts at
boot once Wi-Fi is available; linger
keeps it running after local logout.

## Installation on this CachyOS host

Run `bash ~/.dotfiles/repos/public/vnc-server/setup-ipad-vnc.sh` as `ian`.
The setup script creates one IceWM directory link and one systemd unit copy,
installs packages, prompts for a VNC password, adds a UFW rule for `10.31.0.0/16`
on `wlan0`, and enables the service and linger.
It uses the existing pacman databases without refreshing them separately. If a
mirror reports missing packages, perform the usual full system upgrade and retry.

All VNC files live in `~/.dotfiles/repos/public/vnc-server/`:

- `icewm-vnc/`: preferences, shortcuts, menus, fonts, and theme assets.
- `ipad-vnc-session` and `ipad-vnc-taskbar`: session launch, keyring, and taskbar positioning.
- `ipad-vnc-resolution`: restores the iPad resolution when no viewers remain.
- `ipad-vnc-tmux`: moves tmux servers out of the service cgroup so restarts do not kill them.
- `ipad-vnc.service`: systemd user service.
- `keyring-unlock`: unlocks the KWallet secret service for SSH and herd-core shells.
- `setup-ipad-vnc.sh`: installation and link/copy management.
- `teardown-ipad-vnc.sh`: removal of the service, links, and firewall rule.

The IceWM link is `~/.config/icewm-vnc` → `vnc-server/icewm-vnc`. The unit is
copied to `~/.config/systemd/user/ipad-vnc.service` rather than symlinked,
because `systemctl --user disable` deletes linked units and would then break a
later `enable`. Re-run the script after editing `vnc-server/ipad-vnc.service` so
the installed copy picks up the change, then restart the service; a changed
copy is replaced and the previous one kept as `ipad-vnc.service.bak`.
This setup is independent of `manage.sh` and its per-file `default/` links.
IceWM's local `ahistory` file is ignored by Git.

To refresh only the IceWM link and the installed service copy, without
installing packages or restarting the desktop, run:

```sh
bash ~/.dotfiles/repos/public/vnc-server/setup-ipad-vnc.sh --link-only
```

The script refuses to overwrite unrelated links and replaces a differing unit
copy after saving it as `.bak`. If migrating an old per-file configuration
directory, preserve any local files before replacing that directory with the
single link.

## Connect from iPad

Join the same LAN and add a connection in a VNC client:

- Address: `10.31.0.7`
- Port: `5901` (some clients accept `10.31.0.7:5901` as one field)
- Authentication: VNC password; no username
- Password: the one chosen during setup

The server offers `TLSVnc` and standard `VncAuth` for client compatibility.
Standard VNC authentication does not encrypt desktop traffic. Use this direct
connection only on the trusted LAN; do not forward port 5901 on the router.
The listener binds only to the private IPv4 address on `wlan0`, and UFW permits
the current LAN subnet. Reserve the host's address in the router for a stable
connection address. After a Wi-Fi address change, restart the service.

Tap a window's button on the top taskbar to switch to it. Use the Start
menu's **Applications** submenu to browse installed apps. The terminal icon
beside Start opens Kitty. Window title bars have minimize, maximize/restore,
and close buttons; double-tapping the title bar also maximizes/restores it.
The numbered taskbar buttons switch between three workspaces.

**Control+Option+P** opens Rofi to search installed apps and executable commands
in one list. Type to filter, then press Return or click an entry to launch it.
The Start menu also has **Search apps and commands** for mouse access.
Rofi uses your existing configuration with a Sarasa UI SC font, automatic
display DPI, and the VNC Kitty launch options for terminal-based apps. These
overrides apply only to the IceWM launcher.

The top taskbar uses 80% of the desktop width and sits 4 pixels left of center,
leaving 156 pixels on the left and 164 on the right at 1600×1200 for iPadOS icons.
Maximized windows sit below the bar. Fullscreen windows use the whole screen.
Adjust `TaskBarWidthPercentage` in `icewm-vnc/preferences`
if your client needs more or less corner space.
The session helper `ipad-vnc-taskbar` maintains the 4-pixel offset
after display resizing and IceWM reloads. IceWM's native clock padding remains.

### Magic Keyboard shortcuts

The three custom shortcuts use **Control+Option (⌃⌥)**, sent as Ctrl+Alt by the VNC client.
They do not require function keys, Escape, or a numeric keypad. IceWM does not
bind Command/Super, Globe, or hardware media keys. Space-based launcher shortcuts
are avoided to keep input switching available. Option+Tab and the standard
Ctrl+Alt workspace shortcuts remain enabled, as do Alt+mouse actions.
The Start menu has no keyboard binding; use its taskbar button.
The standard Shift shortcuts for reverse switching and moving windows between
workspaces remain available if the client forwards them.

| Custom shortcut | Action |
| --- | --- |
| ⌃⌥Return | Open Kitty |
| ⌃⌥P | Rofi: search apps and commands |
| ⌃⌥Q | Close window |

Other window actions use IceWM's default bindings. Common defaults include:

| Default shortcut | Action |
| --- | --- |
| Option+Tab / Option+Shift+Tab | Next / previous window |
| ⌃⌥Left / Right | Previous / next workspace |
| ⌃⌥1 / 2 / 3 | Switch workspace |
| ⌃⌥Shift+Left / Right | Take window to adjacent workspace |
| ⌃⌥Shift+1 / 2 / 3 | Take window to workspace |
| ⌃⌥D | Show desktop |
| Option+left drag / Option+right drag | Move / resize window |

The VNC client must forward Control as Ctrl and Option as Alt. iPadOS or the
client can still intercept a combination; the taskbar and title buttons remain
available as a mouse/trackpad fallback. These bindings are stored in
`icewm-vnc/preferences` and `icewm-vnc/keys`.

Kitty remains the default terminal, using your usual Kitty configuration with
X11, 11-point text, and visible window decorations overridden by the VNC
launchers. This font size is scaled by the remote desktop DPI; at 128 DPI,
11 points is approximately 20 pixels. These launch options leave Niri terminals
unchanged and also apply to Rofi's terminal command.
The session clears the inherited `SHELL_ENV_LOADED` guard before starting IceWM
and Kitty, allowing each new shell to load `~/.zshenv` and rebuild its tool paths.
New Kitty windows start maximized. The **iPad Latte** theme uses Kitty's light
Catppuccin Latte window decorations with a dark taskbar matching Waybar.
The bar uses Macchiato crust (`#181926`), with pale text (`#cad3f5`) and a
Macchiato base desktop background (`#24273a`). Window controls are flat, with
a simple app-grid launcher and Sarasa UI SC text matching Waybar. The fallback font list is FontAwesome,
then sans-serif. Title text is 12-point, menus 11-point, and the taskbar 10-point,
with a 41-pixel taskbar and 32-pixel title bars at the initial resolution.
The clock fills the bar's 40-pixel content row and uses the desktop background
color; `TaskBarGraphHeight=40` prevents dark padding above and below it.
Spaces in `TimeFormat` add horizontal padding around the clock text.
Mauve accents follow Niri: `#c6a0f6` and `#8839ef`, with `#8e8bb6`
for inactive borders. Focused task buttons use Waybar's 50% mauve tint,
blended over the dark taskbar into `#6f5d8e`, with light text. The bar uses
solid colors rather than Waybar's transparency.
IceWM uses solid accents here instead of Niri's focus-ring gradient.
Font and size overrides live in `icewm-vnc/prefoverride`.
The theme and its decoration assets live in
`icewm-vnc/themes/ipad-latte/`, included through the directory link.

## Maintenance

### Resolution when switching clients

The server accepts viewer resize requests (`AcceptSetDesktopSize=1`). TigerVNC
Viewer can request a laptop-sized desktop with `RemoteResize=1`; remove any
previous `RemoteResize=0` override to use this. Jump Desktop's VNC connection
keeps the existing server resolution.

`ipad-vnc-resolution` checks this Xvnc process's IPv4 TCP connections every
250 ms. Once no viewer has been connected for half a second, it restores
`VNC_GEOMETRY` (1600×1200 by default) with `xrandr`, using the configured
`VNC_DPI`. Disconnect the laptop and wait about a second before connecting the
iPad. Pending authentication also counts as a connection. Brief reconnects or
overlapping connections keep the current size; the helper never deliberately
resets while another viewer remains connected.

All connected viewers share one desktop resolution. DPI stays at 128 unless
you change `VNC_DPI`; requesting a different resolution does not provide
independent per-client font scaling. Resizing preserves running applications,
though the window manager may rearrange windows to fit the new screen.

### Display scale

`icewm-vnc/environment` sets `VNC_DPI=128` (133% relative to
96 DPI). Use `120` for 125%, `144` for 150%, `168` for 175%, or `192` for 200%.
The directory link exposes this file at `~/.config/icewm-vnc/environment`.
The session sets Xvnc DPI, the display's `Xft.dpi` resource, and XSettings
`Xft/DPI` together, so Xft, GTK, and Qt applications receive the same font DPI.
The settings daemon is scoped to VNC display `:1`; Niri and shared Kitty
configuration are unaffected. Applications can interpret DPI differently,
and IceWM's fixed pixel-sized controls are not automatically scaled.

After changing the value, save remote work and restart `ipad-vnc.service`.
Reopening an application may be required after a live DPI adjustment.
For display scaling details, see [Qt's X11 DPI documentation](https://doc.qt.io/qt-6/highdpi.html#configuring-x11)
and [GTK font DPI](https://docs.gtk.org/gtk3/property.Settings.gtk-xft-dpi.html).

### Keyring

The session starts `ksecretd` on its private D-Bus bus before IceWM and waits
until that process owns `org.freedesktop.secrets`. Nothing else activates that
name: KWallet's D-Bus service file is `org.kde.secretservicecompat`, so GTK, Qt,
and Electron apps would otherwise find no keyring. The daemon uses the existing
KWallet files. It stays locked until an application asks for a secret; the
unlock prompt appears on the VNC display. This service is not a PAM login, so
it does not receive the SDDM wallet key and cannot unlock automatically.
`kwalletd6` still starts on demand for older KWallet clients. A local desktop
that also runs `ksecretd` is a second daemon on the same wallet files; stop one
before unlocking the wallet from the other.

Shells from SSH, tmux, and herd-core see the systemd user bus instead, where
nothing owns `org.freedesktop.secrets`, so `Bun.secrets` and `secret-tool` fail
with `The name is not activatable`. `keyring-unlock` starts `kwalletd6` and
`ksecretd` on that bus with the VNC display, `:1`, and its X authority, because
both daemons need a Qt platform and the wallet password prompt has to appear
somewhere. Once the wallet is open, the daemons keep it open on the shared bus,
so every other SSH or herd-core shell works without repeating this:

```sh
vnc-server/keyring-unlock                      # prompts here, types into the :1 prompt
vnc-server/keyring-unlock --gopass key/kdewallet
vnc-server/keyring-unlock --screen             # type the password on the iPad desktop
vnc-server/keyring-unlock --status             # exit 0 unlocked, 1 locked, 2 no service
vnc-server/keyring-unlock --stop               # kills the daemons, relocking the wallet
```

The unlock state lives in those two daemons, so it ends at `--stop`, at logout,
or when the VNC service restarts. A desktop session unlocks the same wallet files
through PAM at login instead, which is why this is only needed without one.

They run as the transient units `keyring-unlock-kwalletd6` and
`keyring-unlock-ksecretd`, so they outlive the shell that started them and log
to the user journal. A failed run leaves both running, which makes a retry
immediate; `--stop` removes them. The password is read without echo and typed
into the prompt over X, never through argv or a file, and Return is withheld
unless the prompt still holds focus — but that typing is visible to other
clients of the display, so keep the VNC password and the LAN restriction in
place. A wallet that does not exist yet has to be created with a wallet manager
first; the script only unlocks one, and reports the missing collection instead of
typing into KWallet's creation wizard.

These units are the second daemon the private-bus keyring must not race: while
they hold `kdewallet` open, do not unlock the same wallet from the VNC session,
and stop them before working in the other. While they are up but locked, a
secret request from a shell prompts on `:1` and waits there instead of failing
fast, so a stalled script usually means an unanswered prompt on the iPad.

### tmux

The desktop runs in one systemd cgroup. Stopping that service kills every
process still in it, which used to include tmux servers started from Kitty.
`ipad-vnc-tmux` moves each `tmux: server` and the processes it still parents
out of that cgroup into a sibling `tmux-sessions` cgroup. It keeps doing so
while the desktop runs, and the service runs it once more before shutdown.
Restarting therefore closes Kitty, IceWM, and other desktop processes, but
shells, editors, and agents inside tmux keep running. Reattach after the
desktop is back.

The X authority cookie is reused across restarts, so those panes can still
open windows on display `:1`. They keep the private D-Bus address from when
the tmux server started, so keyring and portal calls from them fail until
you start a new tmux server on the new desktop.

### Service commands

```sh
systemctl --user status ipad-vnc
journalctl --user -u ipad-vnc -n 80 --no-pager
systemctl --user restart ipad-vnc
systemctl --user stop ipad-vnc
vncpasswd ~/.config/tigervnc/passwd
```

After editing IceWM preferences, reload just the window manager without closing
applications:

```sh
DISPLAY=:1 XAUTHORITY="$XDG_RUNTIME_DIR/ipad-vnc/Xauthority" icesh restart
```

Restarting the service closes the remote desktop. tmux sessions survive; see
above. To change initial and fallback resolution, write `VNC_GEOMETRY=1920x1440` to
`~/.config/icewm-vnc/environment`, then restart. `VNC_INTERFACE` can also be set in
that file; changing networks requires updating the firewall rule accordingly.

To pause remote access, stop and disable the service:

```sh
systemctl --user disable --now ipad-vnc
```

`systemctl --user enable --now ipad-vnc` turns it back on; the installed unit
survives disabling. The firewall rule is harmless while the service is off, and
the teardown script removes it along with everything else.

To remove the installation, run:

```sh
bash ~/.dotfiles/repos/public/vnc-server/teardown-ipad-vnc.sh
```

It stops and disables the service, removes the installed unit copy and any
saved `ipad-vnc.service.bak`, removes the IceWM link, deletes the `iPad VNC LAN`
firewall rule, and leaves unrelated files alone. Packages, the VNC password,
and tmux sessions are kept. Linger is shared by all user services; add
`--disable-linger` only if no other service needs it.

References: [TigerVNC Xvnc](https://tigervnc.org/doc/Xvnc.html),
[IceWM](https://ice-wm.org/man/icewm.html).
