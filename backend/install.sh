#!/usr/bin/env bash
# All-in-one installer for the token-stats backend stack:
#
#   1. Plugin package → ~/.hermes/plugins/token-stats/
#      (backend routes incl. the WEB DASHBOARD pane entry, web-entry.js)
#   2. plugins.enabled += token-stats in ~/.hermes/config.yaml
#      (edit via ruamel round-trip — comments preserved, backup first)
#   3. Known-ledger daemon → systemd unit token-stats-ledger.service
#      (template paths to THIS repo + the chosen python, enable + start)
#   4. Dashboard restart (port 9119) so the backend mounts
#   5. Smoke check (health route answers 200/401 = mounted, 404 = not)
#
# Idempotent: safe to re-run at any time (e.g. to refresh the plugin
# package after a git pull).
#
# NOTE (v1.0.0): the legacy gateway RPC hooks (usage.history /
# usage.totals, server.py patching) were REMOVED — the plugin backend is
# the supported data path. This installer no longer touches $HERMES_LIB.
#
# Python: the daemon is pure stdlib; fastapi for the plugin backend comes
# from the Hermes host runtime. The script therefore uses the Hermes-bundled
# python (venv shim → tools python) and only VERIFIES importability instead
# of pip-installing anything — nothing outside Hermes itself is needed.
#
# token-stats installer — TWO install modes (v1.0.0):
#
#   1. Full ledger stack (default): plugin backend + known-ledger daemon
#      (history pane with monotonic known counters, custom prices store,
#      web dashboard pane) — everything runs against the dashboard :9119.
#   2. Client-only (--client-only): solely the DESKTOP plugin file,
#      plugin.js → ~/.hermes/desktop-plugins/token-stats/. No backend,
#      no daemon, no dashboard restart — the pane then runs live-only
#      (no session history). For users who just want the chip/pane
#      without any server-side setup.
#
# One-liner (detects the pipe, clones the repo first, then re-execs itself):
#
#   full:      curl -fsSL https://raw.githubusercontent.com/AndiAtom/hermes-token-stats/main/backend/install.sh | bash -s -- --yes
#   client:    curl -fsSL https://raw.githubusercontent.com/AndiAtom/hermes-token-stats/main/backend/install.sh | bash -s -- --client-only --yes
#
# Flags / env:
#   --client-only    install only the desktop plugin file (no backend)
#   --hermes-home X  Hermes home directory      (default ~/.hermes; env
#                    HERMES_HOME applies too — flag wins over env)
#   --no-daemon      skip the ledger daemon setup (plugin backend only)
#   --with-consumers write the optional consumer-tracking config template
#                    (<LEDGER_BASE>/consumers.json, only if absent)
#   --no-restart     do not restart the dashboard (you do it yourself)
#   --yes | ASSUME_YES=1   non-interactive (default answer yes)
#   --doctor         check the environment (paths, python prereqs,
#                    systemd) and exit — install nothing
#   HERMES_LIB       Hermes install root   (default /usr/local/lib/hermes-agent)
#   HERMES_HOME      Hermes home            (default ~/.hermes)
#   DASHBOARD_PORT   dashboard port        (default 9119; digits only)
#   DASHBOARD_HOST   dashboard bind host — Security-Batch B4: leer = Bind des
#                    laufenden Listeners erben, frischer Start = 127.0.0.1;
#                    0.0.0.0 = bewusste LAN-Exposition (Operator-Wahl)
#   INSTALL_DIR      curl-mode clone target (default ~/.hermes-token-stats)
#   REPO_URL         curl-mode clone source (default this repo on GitHub)
#   REPO_REF         curl-mode clone ref    (Security-Batch B6: default main;
#                    pin einen Release-Tag, z.B. REPO_REF=v1.2.1.261202)
set -euo pipefail

# ── curl | bash bootstrap ─────────────────────────────────────────────
# When this script is piped in (curl ... | bash), BASH_SOURCE is unset and
# that case: clone the repo to a PERSISTENT location (the ledger daemon unit
# templates WorkingDirectory= to the repo — a temp clone would break it),
# then re-exec the installer from there with all flags preserved.
if [ -z "${BASH_SOURCE[0]:-}" ]; then
  REPO_URL="${REPO_URL:-https://github.com/AndiAtom/hermes-token-stats.git}"
  # Security-Batch B6: Ref pinnen statt clone-des-default-HEAD — der
  # Bootstrap klont exakt REPO_REF (Env-Knopf; README empfiehlt den
  # Release-Tag) statt "was auch immer remote HEAD gerade ist".
  REPO_REF="${REPO_REF:-main}"
  INSTALL_DIR="${INSTALL_DIR:-$HOME/.hermes-token-stats}"
  printf '\033[1;34m[..]\033[0m %s\n' "piped installer: cloning/updating $INSTALL_DIR from $REPO_URL"
  command -v git >/dev/null 2>&1 \
    || { printf '\033[1;31m[ERROR]\033[0m %s\n' "git not found — required for the curl install" >&2; exit 1; }
  if [ -d "$INSTALL_DIR/.git" ]; then
    # Security-Batch B6: bestehende Checkouts bleiben unverändert —
    # `git pull --ff-only` wechselt den Ref nicht (nur fast-forward auf dem
    # ausgecheckten Branch), ein erneuter --branch-Clone wäre hier wirkungslos.
    git -C "$INSTALL_DIR" pull --ff-only \
      || printf '\033[1;33m[!!]\033[0m %s\n' "git pull failed — continuing with the existing checkout"
  else
    git clone --depth 1 --branch "$REPO_REF" "$REPO_URL" "$INSTALL_DIR"
  fi
  exec bash "$INSTALL_DIR/backend/install.sh" "$@"
fi

# --hermes-home <dir>: flag wins over the HERMES_HOME env (both optional;
# default ~/.hermes). Parsed up front — the whole flag/arg processing is
# ONE while/shift loop here so value flags can consume their argument.
# The mode/update flags set shell vars consumed further below.
DO_DAEMON=1
DO_RESTART=1
DOCTOR=0
CLIENT_ONLY=0
WITH_CONSUMERS=0
HERMES_HOME_ARG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --client-only) CLIENT_ONLY=1 ;;
    --with-consumers) WITH_CONSUMERS=1 ;;
    --no-daemon) DO_DAEMON=0 ;;
    --no-restart) DO_RESTART=0 ;;
    --yes) ASSUME_YES=1 ;;
    --doctor) DOCTOR=1 ;;
    --hermes-home) shift; [ $# -gt 0 ] && HERMES_HOME_ARG="$1" || { echo "[error] --hermes-home needs a directory argument" >&2; exit 2; } ;;
    --hermes-home=*) HERMES_HOME_ARG="${1#--hermes-home=}" ;;
    *) echo "[error] unknown flag: $1" >&2; exit 2 ;;
  esac
  shift
done
if [ -n "$HERMES_HOME_ARG" ]; then
  HERMES_HOME="$HERMES_HOME_ARG"
else
  HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"
fi
HERMES_LIB="${HERMES_LIB:-/usr/local/lib/hermes-agent}"
# Installer layouts (curl installer) keep the checkout in $HERMES_HOME/hermes-agent
# with NO /usr/local install — auto-detect that layout instead of dying in preflight.
if [ ! -d "$HERMES_LIB" ] && [ -d "$HERMES_HOME/hermes-agent" ]; then
  HERMES_LIB="$HERMES_HOME/hermes-agent"
fi
DASHBOARD_PORT="${DASHBOARD_PORT:-9119}"
# Security-Batch B4: Bind-Host für den (Re)Start des Dashboards. Leer =
# Bind des laufenden Listeners erben, frischer Start = 127.0.0.1;
# 0.0.0.0 ist die bewusste Operator-Wahl (LAN-Browse).
DASHBOARD_HOST="${DASHBOARD_HOST:-}"
# launchd label for the macOS ledger LaunchAgent (ignored on Linux).
LAUNCHD_LABEL="${LAUNCHD_LABEL:-ai.hermes.token-stats-ledger}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Python resolution, layout-aware:
#   git installs  → $HERMES_LIB/venv/bin/python (deps bundled)
#   installer     → bundled tools python (deps live in the uv cache, same as the
#                   gateway runtime, which runs the same interpreter with -I and
#                   the archive on sys.path). PYTHONPATH is extended so the
#                   ruamel config validation and the fastapi probe work.
if [ -x "$HERMES_LIB/venv/bin/python" ]; then
  PY="$HERMES_LIB/venv/bin/python"
else
  PY="$(ls -d "$HERMES_HOME"/tools/python-*/bin/python3 2>/dev/null | sort -V | tail -1 || true)"
  [ -n "$PY" ] || PY="$(command -v python3)"
  for _uvdir in "$HERMES_HOME"/cache/uv/archive-v0/*/; do
    [ -d "$_uvdir" ] && PYTHONPATH="${PYTHONPATH:+$PYTHONPATH:}$_uvdir"
  done
  export PYTHONPATH
fi

# (Arg parsing happened up front — see the while/shift loop near the top;
# DO_DAEMON/DO_RESTART/DOCTOR/CLIENT_ONLY keep their parsed values.)

say()  { printf '\033[1;32m[ok]\033[0m  %s\n' "$*"; }
info() { printf '\033[1;34m[..]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!!]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[ERROR]\033[0m %s\n' "$*" >&2; exit 1; }

# ── client-only: desktop plugin file only, then exit ──────────────────
# No backend, no daemon, no dashboard restart, no config edit — the
# plugin degrades gracefully (chip + live-only pane). Ledger backend
# can be added later by re-running the installer WITHOUT --client-only.
# (Placed here because it needs say/die — defined above. --doctor wins
# over --client-only: a combined invocation checks the environment and
# installs NOTHING, consistent with --doctor semantics.)
if [ "$CLIENT_ONLY" = "1" ] && [ "$DOCTOR" = "0" ]; then
  DEST_DIR="$HERMES_HOME/desktop-plugins/token-stats"
  mkdir -p "$DEST_DIR"
  install -m 0644 "$HERE/../plugin.js" "$DEST_DIR/plugin.js"
  if diff -q "$HERE/../plugin.js" "$DEST_DIR/plugin.js" >/dev/null; then
    say "client-only: plugin.js → $DEST_DIR/plugin.js"
  else
    die "client-only: plugin copy failed the diff check"
  fi
  cat <<EOF

Done (client-only). What to check next:
  • Desktop app: ⌘K → "Reload desktop plugins" — the Token Stats Ledger
    chip + pane appear. Without the ledger backend the pane shows
    live-only data (no session history, no custom prices via backend).
  • Want history + custom prices later? Re-run this installer WITHOUT
    --client-only on the machine running the dashboard (port 9119).
  • Manual price overrides work even client-only: drop a prices.json
    next to the plugin file (see the README "Custom prices").
EOF
  exit 0
fi

# ── Preflight ────────────────────────────────────────────────────────
# Fail-fast environment check. Everything the later steps touch is verified
# HERE, before a single file is copied or patched — and every failure message
# names the env knob that fixes it. P=pass, W=warning, F=fatal.
CONFIG="$HERMES_HOME/config.yaml"
echo "── preflight ─────────────────────────────────────────────"
P=0; W=0; F=0
pass() { printf '  [P] %s\n' "$*"; P=$((P+1)); }
skp() { printf '  [W] %s\n' "$*"; W=$((W+1)); }
bad() { printf '  [F] %s\n' "$*"; F=$((F+1)); }

# Security-Batch A2: Charset-Gate für die Env-Pfade, die per sed ins
# systemd-Unit-Templating fließen ($HERE hängt am INSTALL_DIR der curl-
# Installation, python/PYTHONPATH hängen am $HERMES_HOME-Layout): Quotes,
# Backticks und Newlines sind dort nicht behandelbar — sed_escape deckt nur
# & | \ ab, ein Newline würde die ExecStart-Zeile in mehrere Unit-Zeilen
# splitten (= Directive-Injektion). $'\n' ist bash-2+-Syntax, kein bash 4.
case "$HERMES_HOME${INSTALL_DIR:-}" in
  *\'*|*\"*|*'`'*|*$'\n'*)
    die "HERMES_HOME/INSTALL_DIR must not contain quotes, backticks or newlines" ;;
esac

# Security-Batch B4: Port digits-only — DASHBOARD_PORT fließt in die
# ss/lsof-Match-Fragmente und die Smoke-URL; alles andere wäre ein
# Injektionsfenster.
case "$DASHBOARD_PORT" in
  ''|*[!0-9]*) die "DASHBOARD_PORT must be digits only (got: $DASHBOARD_PORT)" ;;
esac

# (1) Hermes install root (git layout, /usr/local, or installer layout)
if [ -d "$HERMES_LIB" ]; then
  pass "Hermes install: $HERMES_LIB ($( [ -x "$HERMES_LIB/venv/bin/python" ] && echo 'git/venv layout' || echo 'installer layout, bundled tools python'))"
else
  bad "Hermes install not found at $HERMES_LIB (set HERMES_LIB; installer layouts live in \$HERMES_HOME/hermes-agent)"
fi

# (2) Hermes home + config
if [ -d "$HERMES_HOME" ]; then
  pass "Hermes home: $HERMES_HOME"
else
  bad "Hermes home not found at $HERMES_HOME (set HERMES_HOME)"
fi
if [ -f "$CONFIG" ]; then
  if [ -w "$CONFIG" ]; then
    pass "config.yaml present and writable: $CONFIG"
  else
    bad "config.yaml not writable: $CONFIG (run as the Hermes user or with sudo)"
  fi
else
  bad "config not found: $CONFIG (set HERMES_HOME)"
fi

# (3) Python + prerequisites
if [ -x "$PY" ]; then
  pass "python: $PY"
else
  bad "Hermes python not found at $PY (broken Hermes install? set HERMES_LIB)"
fi
if [ -x "$PY" ] && "$PY" -c "import sqlite3" 2>/dev/null; then
  pass "python can import sqlite3 (ledger daemon requirement)"
else
  bad "python at $PY cannot import sqlite3 — ledger daemon will not run (broken Hermes python?)"
fi
if [ -x "$PY" ] && "$PY" -c "import fastapi" 2>/dev/null; then
  pass "python can import fastapi (plugin backend requirement)"
else
  skp "python at $PY cannot import fastapi — plugin backend routes will NOT load. Fastapi ships WITH Hermes normally; check your installation."
fi
if [ -x "$PY" ] && "$PY" -c "from ruamel.yaml import YAML" 2>/dev/null; then
  RUAMEL_OK=1
  pass "python can import ruamel.yaml (config.yaml validation)"
else
  RUAMEL_OK=0
  skp "python at $PY cannot import ruamel.yaml — config.yaml edit will skip the YAML parse validation"
fi

# (4) server.py writability — LEGACY CHECK REMOVED (v1.0.0): the installer
# no longer patches $HERMES_LIB (no gateway hooks). Kept as a no-op block
# marker so the preflight numbering in the README stays matching.

# (5) systemd (daemon setup); degraded mode without it
if [ "$DO_DAEMON" = "1" ]; then
  LEDGER_BASE_PF="${LEDGER_BASE:-$HOME/token-stats-ledger}"
  if ! mkdir -p "$LEDGER_BASE_PF" 2>/dev/null; then
    bad "cannot create the ledger base directory $LEDGER_BASE_PF (set LEDGER_BASE to a writable path)"
  elif touch "$LEDGER_BASE_PF/.ts-write-probe" 2>/dev/null; then
    rm -f "$LEDGER_BASE_PF/.ts-write-probe"
    pass "ledger base writable: $LEDGER_BASE_PF"
  else
    bad "ledger base not writable: $LEDGER_BASE_PF — daemon cannot create its DBs (permissions? set LEDGER_BASE)"
  fi
  if command -v systemctl >/dev/null 2>&1; then
    if [ "$(id -u)" = "0" ]; then
      if systemctl list-units >/dev/null 2>&1; then
        pass "systemd available (ledger daemon as SYSTEM unit token-stats-ledger.service)"
      else
        skp "systemctl not usable here — running in degraded mode: --no-daemon, poll the ledger manually via '$PY -m ledger.daemon' in a loop"
        DO_DAEMON=0
      fi
    else
      # Non-root: USER unit (systemd --user). Requires a user session
      # (XDG_RUNTIME_DIR / dbus) — absent on headless SSH into fresh systems.
      if systemctl --user list-units >/dev/null 2>&1; then
        pass "systemd user manager available (ledger daemon as USER unit, no sudo needed)"
      else
        skp "systemd --user not usable (no user session / XDG_RUNTIME_DIR) — degraded mode: --no-daemon. Fix: log in properly (not 'sudo su'), or run the daemon via tmux: $PY -m ledger.daemon"
        DO_DAEMON=0
      fi
    fi
  elif [ "$(uname -s)" = "Darwin" ]; then
    # macOS: launchd is the service manager. A per-user LaunchAgent needs
    # no sudo and starts at login — the equivalent of a systemd user unit.
    if command -v launchctl >/dev/null 2>&1; then
      pass "launchd available (ledger daemon as LaunchAgent $LAUNCHD_LABEL)"
      # A GUI LaunchAgent needs an Aqua login session; a plain SSH shell has
      # none, so bootstrap would fail there (the plist is still written).
      if launchctl print "gui/$(id -u)" >/dev/null 2>&1; then
        pass "GUI login session present (LaunchAgent can bootstrap)"
      else
        skp "no GUI login session for uid $(id -u) — the plist is written but not bootstrapped; it starts at next login. To start now, run from a Terminal window in the GUI (not SSH)."
      fi
    else
      skp "launchctl not found — degraded mode: --no-daemon, poll the ledger manually via '$PY -m ledger.daemon' in a loop"
      DO_DAEMON=0
    fi
  else
    skp "systemctl not found — degraded mode: --no-daemon, poll the ledger manually via '$PY -m ledger.daemon' in a loop"
    DO_DAEMON=0
  fi
fi
if [ "$(uname -s)" != "Darwin" ]; then
  command -v ss >/dev/null 2>&1 || skp "ss not found — dashboard restart falls back to systemctl only"
fi

echo "  ── $P passed, $W warnings, $F fatal"
if [ "$F" -gt 0 ]; then
  die "preflight failed — fix the [F] items above (fatal), then re-run"
fi
if [ "$DOCTOR" = "1" ]; then
  if [ "$W" -gt 0 ]; then
    warn "doctor: $W warning(s) — see [W] items above; install would continue with degraded features"
  else
    say "doctor: environment fully ready for install"
  fi
  exit 0
fi

# ── 1. Plugin package (backend + web dashboard entry) ────────────────
mkdir -p "$HERMES_HOME/plugins/token-stats"
cp -r "$HERE/plugin_pkg/token-stats/." "$HERMES_HOME/plugins/token-stats/"
# byte-verify (skip __pycache__ which the host may have created, and
# user_prices.json which is the USER's override store — v1.0.0: the file
# is never shipped in the repo, so a leftover store must not fail deploys)
if diff -r --exclude=__pycache__ --exclude=user_prices.json "$HERE/plugin_pkg/token-stats" "$HERMES_HOME/plugins/token-stats" >/dev/null; then
  say "plugin package → $HERMES_HOME/plugins/token-stats/ (backend + web entry)"
else
  die "plugin package copy failed the diff check"
fi
[ -f "$HERMES_HOME/plugins/token-stats/dashboard/web-entry.js" ] \
  || die "web-entry.js missing in the deployed package (outdated repo clone? git pull)"

# Desktop plugin file — the packaged app and the WebApp both load desktop
# plugins from THIS host's ~/.hermes/desktop-plugins/. Full-stack always
# deploys it (the README's install section and the epilogue have always
# said so — the copy itself was missing until v1.1.6); pick it up via
# ⌘K → "Reload desktop plugins" or a WebApp browser reload.
DEST_DIR="$HERMES_HOME/desktop-plugins/token-stats"
mkdir -p "$DEST_DIR"
install -m 0644 "$HERE/../plugin.js" "$DEST_DIR/plugin.js"
if diff -q "$HERE/../plugin.js" "$DEST_DIR/plugin.js" >/dev/null; then
  say "desktop plugin file → $DEST_DIR/plugin.js"
else
  die "desktop plugin file copy failed the diff check"
fi

# /tokenstats — native CLI plugin. Own plugin id "tokenstats" (matching the
# command): it needs no gateway route (reads ledger.db directly in mode=ro)
# and must not inherit the desktop plugin's namespace lock.
# v1.1.6: id renamed from "usage" — the command has been /tokenstats since
# v1.1.1, the id finally matches it. Existing installs are migrated in the
# config step below (entry swapped, legacy dir removed after it).
mkdir -p "$HERMES_HOME/plugins/tokenstats"
cp -r "$HERE/plugin_pkg/tokenstats/." "$HERMES_HOME/plugins/tokenstats/"
if diff -r --exclude=__pycache__ "$HERE/plugin_pkg/tokenstats" "$HERMES_HOME/plugins/tokenstats" >/dev/null; then
  say "native plugin → $HERMES_HOME/plugins/tokenstats/ (/tokenstats command)"
else
  die "tokenstats plugin copy failed the diff check"
fi
# the plugin reads its price table from prices.json in that directory (generated
# from plugin.js by scripts/gen_prices_usage.py). Without it every model shows
# "—" for cost — exactly the pure-CLI case this plugin exists for — so a
# missing table is fatal rather than a warning.
[ -f "$HERMES_HOME/plugins/tokenstats/prices.json" ] \
  || die "prices.json missing from the deployed tokenstats plugin (stale clone? run scripts/gen_prices_usage.py)"
# Warn when the shipped table has drifted from the desktop plugin it mirrors.
if [ -f "$HERE/plugin.js" ] && [ -f "$HERE/scripts/gen_prices_usage.py" ]; then
  if "$PY" "$HERE/scripts/gen_prices_usage.py" --check >/dev/null 2>&1; then
    pass "tokenstats price table matches plugin.js"
  else
    warn "tokenstats prices.json is out of date vs plugin.js — /tokenstats costs may differ from the pane. Regenerate: python3 scripts/gen_prices_usage.py"
  fi
fi

# ── 2. Enable the plugin in config.yaml (surgical text insert) ────────
# NO YAML-library round-trip: ruamel reflows the ENTIRE file (indent flips,
# line wrapping, quote styles) even though it preserves comments — verified
# the hard way on a live config. Instead: insert exactly one list item,
# leaving every other byte untouched.
# Hardened for FOREIGN configs (v0.6.2): finds `enabled:` anywhere in the
# plugins block (any key order, comments in between), creates the section
# or the key when missing, handles flow-style lists ([a, b]) and CRLF line
# endings, and REFUSES unrecognized layouts loudly instead of guessing —
# the ruamel validation afterwards is the hard guarantee that nothing
# broken ever reaches the config.
if grep -qE '^\s*-\s*["'"'"']?token-stats["'"'"']?\s*$' "$CONFIG"; then
  say "plugins.enabled already contains token-stats"
else
  # Never clobber an existing backup from a previous run.
  if [ ! -f "$CONFIG.bak-token-stats" ]; then
    cp "$CONFIG" "$CONFIG.bak-token-stats"
  else
    cp "$CONFIG" "$CONFIG.bak-token-stats.$$"
    warn "backup $CONFIG.bak-token-stats existed — wrote $CONFIG.bak-token-stats.$$ instead"
  fi
  TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
  cat > "$TMP" <<'PYEOF'
import re, sys

PLUGIN = "token-stats"
ITEM = "    - " + PLUGIN + "\n"
path = sys.argv[1]
raw = open(path, newline="").read()
crlf = "\r\n" in raw
lines = raw.splitlines(keepends=True)
eol = "\r\n" if crlf else "\n"
out, i, inserted = [], 0, False


def norm(s):
    return s.rstrip("\r\n")


def item_text(s):
    # list item body after '- ', quotes stripped
    return s.strip()[2:].strip().strip("'\"").strip()


while i < len(lines):
    line = lines[i]
    out.append(line)

    # Case A: plugins: block -> locate `enabled:` key ANYWHERE inside the
    # block (any key order, comments between keys). Indent-based: a new
    # top-level key (indent 0) or a key at plugins' own indent ends the block.
    if norm(line) == "plugins:":
        p_indent = 0  # top-level block key by definition
        j = i + 1
        block_end = len(lines)
        enabled_at = None
        while j < len(lines):
            l = norm(lines[j])
            if not l or l.lstrip().startswith("#"):
                j += 1
                continue
            indent = len(l) - len(l.lstrip())
            if indent <= p_indent and not l.lstrip().startswith("- "):
                block_end = j
                break
            if re.match(r"^\s*enabled:\s*(.*)$", l):
                # only the plugins' OWN enabled key (same indent level as
                # sibling keys, not nested deeper)
                if enabled_at is None:
                    enabled_at = j
            j += 1
        if enabled_at is not None:
            e = lines[enabled_at]
            rest = re.match(r"^\s*enabled:\s*(.*)$", norm(e)).group(1).strip()
            if rest.startswith("["):
                # flow style: enabled: [a, b] -> insert into the brackets
                inner = rest[1:-1].strip() if rest.endswith("]") else None
                if inner is None:
                    sys.exit("[error] plugins.enabled flow list not closed on one line — edit by hand")
                items = [x.strip() for x in inner.split(",") if x.strip()]
                if any(item_text("  - " + x) == PLUGIN for x in items):
                    print("[ok] plugins.enabled already contains token-stats (flow)")
                    sys.exit(0)
                items.append(PLUGIN)
                indent = len(norm(e)) - len(norm(e).lstrip())
                new = " " * indent + "enabled: [" + ", ".join(items) + "]"
                lines[enabled_at] = new + eol
                open(path, "w", newline="").writelines(lines)
                sys.exit(0)
            # block style: append after the last item of the list
            k = enabled_at + 1
            while k < block_end and norm(lines[k]).lstrip().startswith("- "):
                k += 1
            if k == enabled_at + 1:
                sys.exit("[error] plugins.enabled found but empty — add '    - token-stats' by hand")
            item_indent = re.match(r"^\s*-", norm(lines[enabled_at + 1])).group(0)
            out = lines[:k] + [item_indent.replace("-", "- " + PLUGIN) + eol] + lines[k:]
            open(path, "w", newline="").writelines(out)
            print("[ok] plugins.enabled += token-stats (backup: config.yaml.bak-token-stats)")
            sys.exit(0)
        # enabled: missing in the block -> insert it right after plugins:,
        # matching the block's key indent (or default 2 spaces)
        key_indent = "  "
        for l in lines[i + 1:block_end]:
            n = norm(l)
            if n and not n.lstrip().startswith("#") and not n.lstrip().startswith("- "):
                key_indent = n[: len(n) - len(n.lstrip())]
                break
        out = lines[: i + 1] + [key_indent + "enabled:" + eol, key_indent + "  - " + PLUGIN + eol] + lines[i + 1:]
        open(path, "w", newline="").writelines(out)
        print("[ok] plugins.enabled created under plugins: (backup: config.yaml.bak-token-stats)")
        sys.exit(0)

    i += 1

# Case B: no plugins: block at all -> append section at EOF (fresh installs).
new_eol = eol if (lines and lines[-1].endswith(eol)) else ("\r\n" if crlf else "\n")
out = lines + ["", "plugins:" + new_eol, "  enabled:" + new_eol, "    - " + PLUGIN + new_eol]
open(path, "w", newline="").writelines(out)
print("[ok] plugins section appended (backup: config.yaml.bak-token-stats)")
PYEOF
  "$PY" "$TMP" "$CONFIG"
  # Validate the result parses as YAML using Hermes' own ruamel — skipped
  # with a warning when ruamel is unavailable (foreign python layouts).
  if [ "${RUAMEL_OK:-0}" = "1" ]; then
    # Security-Batch A3: $CONFIG als argv-Argument, nie im -c-Literal —
    # ein Pfad mit Quotes/Newlines könnte sonst Python-Code injizieren.
    # Print-Output und Assert-Text unverändert zum alten Literal.
    "$PY" -c 'import sys; from ruamel.yaml import YAML; d = YAML().load(open(sys.argv[1])); assert "token-stats" in d["plugins"]["enabled"], "entry missing after edit"; print("[ok] config.yaml parses, token-stats enabled")' "$CONFIG" \
      || die "config.yaml edit failed validation — restore from $CONFIG.bak-token-stats"
  else
    warn "ruamel unavailable — skipped the config.yaml parse validation (insert was surgical; verify by hand if unsure)"
  fi
fi

# The usage plugin needs its own plugins.enabled entry — deploying the
# directory alone leaves it unloaded, so /tokenstats would not register. It is a
# separate plugin ID from token-stats (it needs no ctx.rest namespace), so it
# gets its own insert.
#
# Backup: the token-stats block above only writes $CONFIG.bak-token-stats when
# it actually edits, so on a re-run (token-stats already enabled) there may be
# no backup at all. Take one here when the first edit would not have.
# True only when the PLUGINS block's enabled key is flow style. A bare
# `grep enabled:` would also match unrelated blocks (`other: enabled: [...]`),
# and the flow insert would then rewrite the wrong list.
plugins_flow_enabled() {
  "$PY" - "$CONFIG" <<'PYCHK'
import re, sys
lines = open(sys.argv[1], newline="").read().splitlines()
in_plugins = False
for s in lines:
    if not s.startswith((" ", "\t")):
        in_plugins = (s.strip() == "plugins:")
        continue
    if in_plugins and re.match(r"^\s+enabled:\s*\[", s):
        sys.exit(0)
sys.exit(1)
PYCHK
}

if [ ! -f "$CONFIG.bak-token-stats" ]; then
  cp "$CONFIG" "$CONFIG.bak-token-stats"
fi

# ── v1.1.6 migration: swap the legacy entry "usage" → "tokenstats" ────
# Runs BEFORE the insert gate, so a migrated install reads as "already
# contains tokenstats" and the insert below stays a pure no-op. Preserves
# the list the entry sits in — a deliberately disabled plugin stays
# disabled. Handles both config styles (block items + flow lists) and only
# touches the top-level plugins: block.
"$PY" - "$CONFIG" <<'PYMIG'
import re, sys

path = sys.argv[1]
raw = open(path, newline="").read()
eol = "\r\n" if "\r\n" in raw else "\n"
lines = raw.splitlines(keepends=True)
in_plugins = False
changed = 0
for i, line in enumerate(lines):
    s = line.rstrip("\r\n")
    if not s.startswith((" ", "\t")):
        in_plugins = (s.strip() == "plugins:")
        continue
    if not in_plugins:
        continue
    # Flow style: enabled: [a, b, usage, c] (same for a flow-style disabled:)
    m = re.match(r"^(\s+)(\w+):\s*\[(.*)\]\s*$", s)
    if m and m.group(2) in ("enabled", "disabled"):
        items = [x.strip() for x in m.group(3).split(",") if x.strip()]
        new = []
        for x in items:
            if x.strip("'\"") == "usage":
                x = x.replace("usage", "tokenstats")
                changed += 1
            new.append(x)
        lines[i] = f"{m.group(1)}{m.group(2)}: [{', '.join(new)}]" + eol
        continue
    # Block style list item: - usage (quote-tolerant, matching the gate below)
    m = re.match(r"^(\s*-\s+)[\"']?usage[\"']?\s*$", s)
    if m:
        lines[i] = m.group(1) + "tokenstats" + eol
        changed += 1
if changed:
    open(path, "w", newline="").writelines(lines)
    print(f"[ok] migrated plugins entry: usage → tokenstats ({changed} entr{'y' if changed == 1 else 'ies'})")
PYMIG

if grep -qE '^\s*-\s*["'"'"']?tokenstats["'"'"']?\s*$' "$CONFIG"; then
  say "plugins.enabled already contains tokenstats"
else
  if plugins_flow_enabled; then
    # Flow style (`enabled: [a, b]`) has no `- item` lines to append after.
    # Rewrite the flow list in place, anchored to the plugins block.
    "$PY" - "$CONFIG" <<'PYEOF3'
import re, sys

path = sys.argv[1]
raw = open(path, newline="").read()
eol = "\r\n" if "\r\n" in raw else "\n"

lines = raw.splitlines(keepends=True)
in_plugins = False
for i, line in enumerate(lines):
    s = line.rstrip("\r\n")
    # Only consider the top-level plugins: block — an `enabled: [...]`
    # under any other key must never be touched.
    if not s.startswith((" ", "\t")):
        in_plugins = (s.strip() == "plugins:")
        continue
    if not in_plugins:
        continue
    m = re.match(r"^(\s+)enabled:\s*\[(.*)\]\s*$", s)
    if not m:
        continue
    indent, body = m.group(1), m.group(2)
    items = [x.strip().strip("'\"") for x in body.split(",") if x.strip()]
    if "tokenstats" in items:
        sys.exit(0)
    items.append("tokenstats")
    lines[i] = f"{indent}enabled: [{', '.join(items)}]" + eol
    open(path, "w", newline="").writelines(lines)
    print("[ok] plugins.enabled += tokenstats (flow style)")
    sys.exit(0)

sys.exit("no flow-style enabled: list under plugins:")
PYEOF3
    if [ "$?" = "0" ]; then
      if [ "${RUAMEL_OK:-0}" = "1" ]; then
        # Security-Batch A3: $CONFIG als argv-Argument, nie im -c-Literal
        # (Assert-Text und Print-Output unverändert).
        "$PY" -c 'import sys; from ruamel.yaml import YAML; d = YAML().load(open(sys.argv[1])); assert "tokenstats" in d["plugins"]["enabled"], "tokenstats entry missing"; print("[ok] config.yaml parses, tokenstats enabled")' "$CONFIG" \
          || die "config.yaml edit failed validation for tokenstats — restore from $CONFIG.bak-token-stats (if present)"
      fi
    else
      warn "could not add 'tokenstats' to the flow-style plugins.enabled — add it by hand to enable /tokenstats"
    fi
  elif grep -qE '^\s*enabled:' "$CONFIG"; then
    "$PY" - "$CONFIG" <<'PYEOF2'
import re, sys

path = sys.argv[1]
raw = open(path, newline="").read()
eol = "\r\n" if "\r\n" in raw else "\n"
lines = raw.splitlines(keepends=True)

out, in_plugins, in_enabled, last_item = [], False, False, None
for line in lines:
    out.append(line)
    s = line.rstrip("\r\n")
    # A top-level `plugins:` block.
    if not s.startswith((" ", "\t")) and s.strip() == "plugins:":
        in_plugins = True
        continue
    # Any other top-level key ends the block.
    if not s.startswith((" ", "\t")) and s.strip():
        in_plugins = False
        in_enabled = False
        continue
    if in_plugins and re.match(r"^\s+enabled:", s):
        in_enabled = True
        continue
    # A sibling key inside the plugins: block (e.g. `disabled:`) ENDS the
    # enabled list — without this, last_item tracks list items of every
    # following block too and `- usage` lands in the wrong list (verified
    # against a stock config with enabled: + disabled: + entries:).
    if in_enabled and re.match(r"^\s+\S", s) and not re.match(r"^\s+-\s+", s):
        in_enabled = False
        continue
    if in_enabled and re.match(r"^\s+-\s+", s):
        # Remember where the LAST list item ends, so the new entry is
        # appended at the end of the list rather than spliced into it.
        last_item = len(out)

if last_item is None:
    sys.exit("no plugins.enabled list items found to append after")

indent = re.match(r"^(\s+)-", lines[last_item - 1]).group(1)
out.insert(last_item, indent + "- tokenstats" + eol)

open(path, "w", newline="").writelines(out)
print("[ok] plugins.enabled += tokenstats")
PYEOF2
    if [ "$?" = "0" ]; then
      if [ "${RUAMEL_OK:-0}" = "1" ]; then
        # Security-Batch A3: $CONFIG als argv-Argument, nie im -c-Literal
        # (Assert-Text und Print-Output unverändert).
        "$PY" -c 'import sys; from ruamel.yaml import YAML; d = YAML().load(open(sys.argv[1])); assert "tokenstats" in d["plugins"]["enabled"], "tokenstats entry missing"; print("[ok] config.yaml parses, tokenstats enabled")' "$CONFIG" \
          || die "config.yaml edit failed validation for tokenstats — restore from $CONFIG.bak-token-stats (if present)"
      fi
    else
      warn "could not append 'tokenstats' to plugins.enabled — add '    - tokenstats' by hand to enable /tokenstats"
    fi
  else
    warn "no plugins.enabled section found — add '    - tokenstats' under plugins: by hand to enable /tokenstats"
  fi
fi

# ── v1.1.6 migration: remove the legacy usage plugin dir ──────────────
# Only after the config step: while the config still references "usage"
# the old dir keeps that install degraded-but-working, so removal is
# conditional on the entry being gone. The plugin's own name: marker
# guards against touching a foreign dir that happens to be called usage.
LEGACY_USAGE_DIR="$HERMES_HOME/plugins/usage"
if [ -d "$LEGACY_USAGE_DIR" ]; then
  if [ -f "$LEGACY_USAGE_DIR/plugin.yaml" ] && grep -q '^name: usage' "$LEGACY_USAGE_DIR/plugin.yaml"; then
    if grep -qE '^\s*-\s*["'"'"']?usage["'"'"']?\s*$' "$CONFIG"; then
      warn "legacy dir usage/ kept — the config still lists 'usage'; remove that entry by hand, then re-run to clean up"
    else
      rm -rf "$LEGACY_USAGE_DIR"
      say "migrated: removed legacy plugin dir usage/ (the id is tokenstats now)"
    fi
  else
    warn "found $LEGACY_USAGE_DIR without a 'name: usage' marker — not this plugin's legacy copy, leaving it alone"
  fi
fi

# ── 3. Known-ledger daemon (systemd on Linux, launchd on macOS) ──────
if [ "$DO_DAEMON" = "1" ]; then
  LEDGER_BASE="${LEDGER_BASE:-$HOME/token-stats-ledger}"
  mkdir -p "$LEDGER_BASE"

if [ "$(uname -s)" = "Darwin" ]; then
  # ── macOS: LaunchAgent ─────────────────────────────────────────────
  # Per-user LaunchAgent (~/Library/LaunchAgents): no sudo, starts at login,
  # dies with the session — the direct equivalent of the systemd user unit.
  # RunAtLoad + KeepAlive replace enable-at-boot + Restart=always.
  # Paths are absolute: launchd does no shell expansion.
  # Security-Batch B5: Label-Charset-Gate VOR der ersten Verwendung — das
  # Label landet im plist-Label-Key UND im LA_DST-Dateinamen; erlaubt sind
  # nur Buchstaben, Ziffern, Punkt, Bindestrich. Quotes/Spaces/Slashes
  # brechen die plist bzw. den Pfad. (Das Gate sitzt bewusst IM Darwin-Zweig:
  # Linux überspringt ihn — dort wird das Label nirgends verwendet, ein
  # globales Gate wäre Overreach. Und oben bei der Env-Annahme ist die()
  # noch nicht definiert.)
  case "$LAUNCHD_LABEL" in
    *[!A-Za-z0-9.-]*) die "LAUNCHD_LABEL: letters, digits, dot, hyphen only" ;;
  esac
  LA_DIR="$HOME/Library/LaunchAgents"
  LA_DST="$LA_DIR/$LAUNCHD_LABEL.plist"
  LOG_DIR="$HOME/Library/Logs/token-stats"
  mkdir -p "$LA_DIR" "$LOG_DIR"

  # Escape XML metacharacters — a HOME path with & or < would otherwise
  # produce a plist launchd refuses to parse.
  xml_esc() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
  # Security-Batch B5: Label doppelt gesichert — Charset-Gate + xml_esc.
  # LA_DST behält das raw-Label: das Gate macht den Dateinamen sicher.
  LAUNCHD_X="$(xml_esc "$LAUNCHD_LABEL")"
  PY_X="$(xml_esc "$PY")"
  HERE_X="$(xml_esc "$HERE")"
  LEDGER_X="$(xml_esc "$LEDGER_BASE")"
  LOG_X="$(xml_esc "$LOG_DIR")"

  cat > "$LA_DST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>$LAUNCHD_X</string>
	<key>ProgramArguments</key>
	<array>
		<string>$PY_X</string>
		<string>-m</string>
		<string>ledger.daemon</string>
	</array>
	<key>WorkingDirectory</key>
	<string>$HERE_X</string>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PYTHONPATH</key>
		<string>$HERE_X</string>
		<key>LEDGER_BASE</key>
		<string>$LEDGER_X</string>
		<key>PYTHONUNBUFFERED</key>
		<string>1</string>
	</dict>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>ThrottleInterval</key>
	<integer>15</integer>
	<key>ProcessType</key>
	<string>Background</string>
	<key>StandardOutPath</key>
	<string>$LOG_X/ledger.log</string>
	<key>StandardErrorPath</key>
	<string>$LOG_X/ledger.log</string>
</dict>
</plist>
PLIST

  if plutil -lint "$LA_DST" >/dev/null 2>&1; then
    say "LaunchAgent written: $LA_DST"
  else
    bad "generated plist failed plutil validation — launchd would refuse it"
  fi

  # bootout first so a re-install reloads the new plist; it fails when the
  # job is not loaded, which is the normal first-install case.
  launchctl bootout "gui/$(id -u)/$LAUNCHD_LABEL" >/dev/null 2>&1 || true
  if launchctl bootstrap "gui/$(id -u)" "$LA_DST" >/dev/null 2>&1; then
    say "ledger daemon loaded (LaunchAgent $LAUNCHD_LABEL)"
  else
    warn "could not bootstrap the LaunchAgent now (no GUI session?) — it starts at next login. To start now, from a GUI Terminal: launchctl bootstrap gui/\$(id -u) \"$LA_DST\""
  fi

  sleep 2
  ACTIVE=0
  launchctl print "gui/$(id -u)/$LAUNCHD_LABEL" 2>/dev/null | grep -q "state = running" && ACTIVE=1
  if [ "$ACTIVE" = "1" ]; then
    say "ledger daemon active (LaunchAgent templated: python=$PY, repo=$HERE)"
  elif launchctl print "gui/$(id -u)/$LAUNCHD_LABEL" >/dev/null 2>&1; then
    warn "LaunchAgent loaded but not running — check: tail -30 $LOG_DIR/ledger.log"
  else
    info "LaunchAgent not loaded yet (starts at next login) — manual run: $PY -m ledger.daemon"
  fi
else
  # ── Linux: systemd ─────────────────────────────────────────────────
  UNIT_SRC="$HERE/ledger/token-stats-ledger.service"
  # Template the unit: python + repo dir are host-specific and systemd does
  # no ~/$HOME expansion in ExecStart/WorkingDirectory. The sed patterns
  # anchor on the three known keys of the shipped unit file (ExecStart=,
  # WorkingDirectory=, Environment=PYTHONPATH=) — full-line replacement,
  # so paths containing spaces would still land correctly.
  # Ledger paths do NOT need templating: daemon and plugin backend both
  # resolve ~/token-stats-ledger at runtime in their own process — they
  # agree as long as both run as the SAME user (root system unit / root
  # dashboard, or user unit / user dashboard).
  # Unit scope follows the invoking user: a non-root user gets a USER unit
  # (systemd --user) — running a root system unit would write the ledger
  # to /root/token-stats-ledger while the user-owned dashboard process
  # reads ~/token-stats-ledger → empty pane, plus root-owned WAL/shm files
  # the user could not write. User units need lingering enabled for
  # headless hosts (survive logout); warned about below.
  # Security-Batch A2: Replacement-Werte escapen — &, | und Backslash in
  # $PY/$HERE/$LEDGER_BASE sind sed-Metazeichen (Delimiter ist |, & refe-
  # renziert den Match) und könnten sonst die generierte Unit-Zeile mani-
  # pulieren. Newlines sind durch das Preflight-Charset-Gate ausgeschlossen
  # (sie würden die Replacement-Zeile splitten = Directive-Injektion).
  sed_escape() { printf '%s' "$1" | sed -e 's/[&|\\]/\\&/g'; }
  write_unit() {
    # User units boot via default.target (multi-user.target does not exist
    # in the user manager — enable would link a dead target and the daemon
    # would not autostart at next login).
    if [ "$(id -u)" = "0" ]; then WANT="multi-user.target"; else WANT="default.target"; fi
    # Security-Batch A1-Interface: ReadWritePaths aus der effektiven
    # Installer-Env templaten (Plan-Task A1: "Installer templated den
    # effektiven LEDGER_BASE-Wert"). Die shipped Unit trägt nur den Default;
    # mit ProtectSystem=strict müsste ein Operator-Override hier in die Unit,
    # sonst schreibt der Daemon ins Leere (und Non-Root-Installs hätten den
    # /root-Default-Pfad, den sie nicht schreiben können).
    sed -e "s|ExecStart=.*|ExecStart=$(sed_escape "$PY") -m ledger.daemon|" \
        -e "s|WorkingDirectory=.*|WorkingDirectory=$(sed_escape "$HERE")|" \
        -e "s|Environment=PYTHONPATH=.*|Environment=PYTHONPATH=$(sed_escape "$HERE")|" \
        -e "s|^ReadWritePaths=.*|ReadWritePaths=$(sed_escape "$LEDGER_BASE")|" \
        -e "s|^WantedBy=.*|WantedBy=$WANT|" \
        "$UNIT_SRC"
  }
  if [ "$(id -u)" = "0" ]; then
    UNIT_DST="/etc/systemd/system/token-stats-ledger.service"
    if [ -f "$UNIT_DST" ] && [ -w "$UNIT_DST" ]; then
      write_unit > "$UNIT_DST"
    elif command -v sudo >/dev/null 2>&1; then
      write_unit | sudo tee "$UNIT_DST" >/dev/null
    else
      write_unit > "$UNIT_DST"
    fi
    systemctl daemon-reload
    systemctl enable --now token-stats-ledger.service
  else
    # Non-root: USER unit — no sudo needed, no root-owned ledger files.
    # Old system-unit installs (root-era) must not shadow the user unit.
    if [ -f /etc/systemd/system/token-stats-ledger.service ]; then
      warn "found a ROOT system unit /etc/systemd/system/token-stats-ledger.service from an earlier root install — it writes the ledger to /root/... while your dashboard reads ~/token-stats-ledger. Stop/disable it as root if this host was previously installed as root."
    fi
    UNIT_DST="$HOME/.config/systemd/user/token-stats-ledger.service"
    mkdir -p "$HOME/.config/systemd/user"
    write_unit > "$UNIT_DST"
    systemctl --user daemon-reload
    systemctl --user enable --now token-stats-ledger.service
    # Headless hosts: user units die at logout unless lingering is enabled.
    if ! loginctl show-user "$USER" 2>/dev/null | grep -q '^Linger=yes'; then
      if loginctl enable-linger "$USER" 2>/dev/null; then
        say "enabled lingering for user $USER (user unit survives logout on headless hosts)"
      else
        warn "could not enable lingering for $USER — the daemon stops when you log out. Fix: sudo loginctl enable-linger $USER"
      fi
    fi
  fi
  sleep 2
  if [ "$(id -u)" = "0" ]; then
    ACTIVE=0; systemctl is-active --quiet token-stats-ledger.service && ACTIVE=1
  else
    ACTIVE=0; systemctl --user is-active --quiet token-stats-ledger.service && ACTIVE=1
  fi
  if [ "$ACTIVE" = "1" ]; then
    say "ledger daemon active (unit templated: python=$PY, repo=$HERE, scope=$( [ "$(id -u)" = "0" ] && echo system || echo user))"
  else
    warn "ledger daemon did not come up — check: journalctl $( [ "$(id -u)" = "0" ] || echo '--user') -u token-stats-ledger -n 30"
  fi
fi
fi

# ── 3b. Optional: consumer tracking config (--with-consumers) ────────
# Consumer tracking (usage of non-Hermes services, e.g. Hindsight) is
# opt-in: the daemon polls a source only when <LEDGER_BASE>/consumers.json
# exists and the entry is enabled. Without the flag nothing is written —
# the backend then simply reports an empty consumer list.
if [ "$WITH_CONSUMERS" = "1" ]; then
  LEDGER_BASE_C="${LEDGER_BASE:-$HOME/token-stats-ledger}"
  mkdir -p "$LEDGER_BASE_C"
  if [ -f "$LEDGER_BASE_C/consumers.json" ]; then
    info "consumers config already exists: $LEDGER_BASE_C/consumers.json (left untouched)"
  else
    install -m 0600 "$HERE/consumers.example.json" "$LEDGER_BASE_C/consumers.json"
    say "consumers config template → $LEDGER_BASE_C/consumers.json"
    info "  edit it: set enabled=true + base_url/bank_id of your source (e.g. Hindsight), then restart the ledger daemon"
  fi
fi

# ── 4. Restart the dashboard so the backend + web entry mount ─────────
# IMPORTANT: the desktop app and the web dashboard talk to the DASHBOARD
# process (default port 9119), not the messaging gateway. The plugin
# manifest/script caches are per-process — without a restart the new
# web entry stays invisible.
if [ "$DO_RESTART" = "1" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    if systemctl --user is-active hermes-dashboard.service >/dev/null 2>&1; then
      systemctl --user restart hermes-dashboard.service; info "restarted user unit hermes-dashboard.service"
    elif systemctl is-active hermes-dashboard.service >/dev/null 2>&1; then
      sudo systemctl restart hermes-dashboard.service; info "restarted system unit hermes-dashboard.service"
    fi
  fi
  # Fallback (bare-process setup): dashboard runs as a bare process on the port.
  # `ss` and `setsid` are Linux-only: macOS uses lsof for the probe and a
  # plain nohup launch (nohup already detaches; setsid only added a new
  # session, which the installer does not need).
  # Security-Batch B4: drei Änderungen am Restart-Pfad:
  #   (1) Bind-Erbe: der Relaunch übernimmt den Bind des laufenden
  #       Listeners (0.0.0.0 bleibt 0.0.0.0 — kein verdeckter Exposure-
  #       Wechsel); ein frischer Start defaultet auf Loopback. DASHBOARD_HOST
  #       (Env) überschreibt beides.
  #   (2) Kill-Identität: port_pid liefert nur noch HERMES-eigene Prozesse
  #       — die Prozess-Spalte der ss-Zeile muss "hermes" sein (live
  #       verifiziert am Gateway :9120: users:(("hermes",pid=...))). Ein
  #       Fremd-Prozess auf dem Port wird gemeldet und ÜBERSPRUNGEN,
  #       nie gekillt.
  #   (3) port_any_pid/port_bind sind die ungefilterten Pendants für die
  #       Fremd-Erkennung bzw. das Auslesen des bisherigen Binds.
  if [ "$(uname -s)" = "Darwin" ]; then
    port_pid() { lsof -nP -a -c hermes -iTCP:"$DASHBOARD_PORT" -sTCP:LISTEN -t 2>/dev/null | head -1; }
    port_any_pid() { lsof -nP -iTCP:"$DASHBOARD_PORT" -sTCP:LISTEN -t 2>/dev/null | head -1; }
    # Bind-Host aus der Local-Address-Spalte: tokenweiser Match (NF-statt
    # Spaltenindex — lsof-Feldpositionen variieren mit Version/Optionen).
    port_bind() { lsof -nP -iTCP:"$DASHBOARD_PORT" -sTCP:LISTEN 2>/dev/null | awk -v p=":$DASHBOARD_PORT" 'NR > 1 { for (i = 1; i <= NF; i++) if ($i ~ p"$") { print substr($i, 1, length($i) - length(p)); exit } }'; }
    start_dashboard() {
      nohup hermes dashboard --host "$HOST_TO_USE" --port "$DASHBOARD_PORT" --no-open \
        >> "$HERMES_HOME/dashboard-restart.log" 2>&1 &
    }
  else
    port_pid() { ss -tlnp 2>/dev/null | grep ":$DASHBOARD_PORT " | grep -F '"hermes",' | grep -oP 'pid=\K[0-9]+' | head -1; }
    port_any_pid() { ss -tlnp 2>/dev/null | grep ":$DASHBOARD_PORT " | grep -oP 'pid=\K[0-9]+' | head -1; }
    # Bind-Host aus der $4-Spalte (Local Address). Wichtig: $-Anker statt
    # trailing space (awk-Felder sind whitespace-split — ein ":9119 "-Match
    # träfe nie; ":9119$" schließt dafür :91190-Präfixkollisionen aus).
    port_bind() { ss -tlnp 2>/dev/null | awk -v p=":$DASHBOARD_PORT" '$4 ~ p"$" {split($4, a, ":"); print a[1]}' | head -1; }
    start_dashboard() {
      setsid nohup hermes dashboard --host "$HOST_TO_USE" --port "$DASHBOARD_PORT" --no-open \
        >> "$HERMES_HOME/dashboard-restart.log" 2>&1 &
    }
  fi
  # Bind des laufenden Listeners auslesen (VOR dem Kill) und normalisieren:
  # "*" (lsof / jede-Interface) → 0.0.0.0; nicht portabel vererbbare Tokens
  # (IPv6-Klammern) → leer → konservativ Loopback, statt das Exposure zu
  # erraten — Verengung ist die sichere Richtung, verbreitern tut nur
  # DASHBOARD_HOST.
  PREV_HOST="$(port_bind || true)"
  case "$PREV_HOST" in
    "*") PREV_HOST="0.0.0.0" ;;
    ""|\[*) PREV_HOST="" ;;
  esac
  HOST_TO_USE="${DASHBOARD_HOST:-${PREV_HOST:-127.0.0.1}}"
  PID="$(port_pid || true)"
  ANY="$(port_any_pid || true)"
  if [ -n "$ANY" ] && [ -z "$PID" ]; then
    warn "port :$DASHBOARD_PORT is held by a foreign (non-hermes) process — NOT killing it, NOT starting a second dashboard. Free the port or set DASHBOARD_PORT."
  else
    if [ -z "$PID" ]; then
      info "no listener on :$DASHBOARD_PORT — starting one (bind: $HOST_TO_USE)"
      start_dashboard
    else
      kill "$PID" 2>/dev/null || true
      for _ in $(seq 1 10); do [ -z "$(port_pid || true)" ] && break; sleep 1; done
      start_dashboard
      info "old dashboard (PID $PID) killed, relaunching on $HOST_TO_USE"
    fi
    # wait for the port to accept connections again
    UP=0
    for _ in $(seq 1 20); do
      if [ -n "$(port_pid || true)" ]; then UP=1; break; fi
      sleep 1
    done
    if [ "$UP" = "1" ]; then
      say "dashboard listening on $HOST_TO_USE:$DASHBOARD_PORT (log: $HERMES_HOME/dashboard-restart.log)"
    else
      warn "dashboard did not come back on $HOST_TO_USE:$DASHBOARD_PORT within 20 s — start it manually: hermes dashboard --host $HOST_TO_USE --port $DASHBOARD_PORT --no-open"
    fi
  fi
fi

# ── 5. Smoke check ────────────────────────────────────────────────────
sleep 2
# Security-Batch B4: Probe auf den GEWÄHLTEN Host. Der Restart-Pfad hat
# HOST_TO_USE gesetzt (Env-Override oder ererbter Bind); ohne Restart
# (--no-restart) gilt der Loopback-Fallback — lokal ist 127.0.0.1 auch
# bei einem 0.0.0.0-Bind immer erreichbar.
SMOKE_HOST="${HOST_TO_USE:-127.0.0.1}"
CODE="$(curl -s -o /dev/null -w '%{http_code}' "http://$SMOKE_HOST:$DASHBOARD_PORT/api/plugins/token-stats/health" || true)"
case "$CODE" in
  200) say "smoke: /api/plugins/token-stats/health → 200 via $SMOKE_HOST:$DASHBOARD_PORT (backend mounted, auth open on this bind)" ;;
  401) say "smoke: health route answers 401 via $SMOKE_HOST:$DASHBOARD_PORT → backend MOUNTED (auth-gated; log into the dashboard to use it)" ;;
  404) warn "smoke: health route → 404 — backend not mounted. Was the dashboard restarted? Is token-stats in plugins.enabled? Restart the dashboard process and reload." ;;
  000) warn "smoke: dashboard on $SMOKE_HOST:$DASHBOARD_PORT not reachable (skipped)" ;;
  *)   warn "smoke: unexpected status $CODE — check the dashboard log" ;;
esac

if [ "$(uname -s)" = "Darwin" ]; then
  STAT_CMD="launchctl print gui/\$(id -u)/$LAUNCHD_LABEL  (logs: tail -f ~/Library/Logs/token-stats/ledger.log)"
elif [ "$(id -u)" = "0" ]; then
  STAT_CMD="systemctl status token-stats-ledger"
else
  STAT_CMD="systemctl --user status token-stats-ledger"
fi
cat <<EOF

Done. What to check next:
  • Web dashboard:  open http://<host>:9119/token-stats  (hard-reload if open) — Token Stats tab in the sidebar
  • Desktop plugin: the installer just deployed it — reload in the app via ⌘K → "Reload desktop plugins" (client-only installs: re-run with --client-only)
  • Daemon:         $STAT_CMD
EOF
