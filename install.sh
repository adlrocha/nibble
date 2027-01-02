#!/bin/bash
# install.sh — build and install nibble end-to-end
#
# Install or update with one command, from anywhere:
#   curl -fsSL https://raw.githubusercontent.com/adlrocha/nibble/main/install.sh | bash
#
# Piped like that, the script fetches the source into
# ~/.local/share/nibble/src (cloning it the first time, updating it after),
# then runs that checkout's install.sh. Run from a checkout, it installs that
# checkout:
#   ./install.sh                    # full install / upgrade
#   ./install.sh --recover backup.zip  # install fresh then restore from backup
#
# Options go through the pipe with `bash -s --`, e.g.
#   curl -fsSL …/install.sh | bash -s -- --ref v1.2.0 --rebuild

set -e

BOLD='\033[1m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

BIN_DIR="$HOME/.local/bin"
WRAPPERS_DIR="$HOME/.nibble/wrappers"
CLAUDE_SETTINGS="$HOME/.claude/settings.json"

step() { echo -e "\n${BOLD}▶ $1${NC}"; }
ok()   { echo -e "  ${GREEN}✓${NC} $1"; }
warn() { echo -e "  ${YELLOW}!${NC} $1"; }
die()  { echo -e "  ${RED}✗${NC} $1" >&2; exit 1; }

# ── 0. Fetch the source (one-command install) ────────────────────────────────
DEFAULT_REPO_URL="https://github.com/adlrocha/nibble.git"
DEFAULT_SRC_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/nibble/src"
RAW_INSTALLER="https://raw.githubusercontent.com/adlrocha/nibble/main/install.sh"
ONE_LINE="curl -fsSL $RAW_INSTALLER | bash"
# Whether NIBBLE_REF came from the caller (it only means something to the
# one-command install), before it gets its default.
REF_FROM_ENV="${NIBBLE_REF:+yes}"
NIBBLE_REPO_URL="${NIBBLE_REPO_URL:-$DEFAULT_REPO_URL}"
NIBBLE_REF="${NIBBLE_REF:-main}"
NIBBLE_SRC_DIR="${NIBBLE_SRC_DIR:-$DEFAULT_SRC_DIR}"
# Written into the .git of a checkout this installer cloned. Only such a
# checkout is ever reset by an update or deleted by uninstall.sh, so pointing
# NIBBLE_SRC_DIR at a clone you work in can't lose that work.
MANAGED_MARKER=".git/nibble-installer-managed"

is_nibble_checkout() {
    [ -f "$1/Cargo.toml" ] && grep -q '^name = "nibble"$' "$1/Cargo.toml"
}

# The directory this script really lives in (symlinks followed), or nothing
# when it came through a pipe: then BASH_SOURCE is empty or not a regular
# file, whatever the current directory is.
script_dir() {
    local self="${BASH_SOURCE[0]:-}" link
    { [ -n "$self" ] && [ -f "$self" ]; } || return 0
    while [ -L "$self" ]; do
        link="$(readlink "$self")"
        case "$link" in
            /*) self="$link" ;;
            *) self="$(dirname "$self")/$link" ;;
        esac
    done
    (cd "$(dirname "$self")" && pwd)
}

# The one-command install with the same repository, checkout and ref as this
# run, followed by any extra flags ("$*"), for the hints this script prints.
one_command() {
    local env="" flags="$*"
    [ "$NIBBLE_REPO_URL" = "$DEFAULT_REPO_URL" ] || env+="NIBBLE_REPO_URL=$(printf '%q' "$NIBBLE_REPO_URL") "
    [ "$NIBBLE_SRC_DIR" = "$DEFAULT_SRC_DIR" ] || env+="NIBBLE_SRC_DIR=$(printf '%q' "$NIBBLE_SRC_DIR") "
    [ "$NIBBLE_REF" = main ] || flags="--ref $(printf '%q' "$NIBBLE_REF")${flags:+ $flags}"
    if [ -n "$flags" ]; then
        echo "curl -fsSL $RAW_INSTALLER | ${env}bash -s -- $flags"
    else
        echo "curl -fsSL $RAW_INSTALLER | ${env}bash"
    fi
}

# Clones or updates the managed checkout at NIBBLE_REF, then hands over to
# its install.sh with the remaining arguments. Never returns.
fetch_and_install() {
    local args=() commit
    while [ $# -gt 0 ]; do
        case "$1" in
            --ref)
                { [ -n "${2:-}" ] && [ "${2#-}" = "$2" ]; } || die "--ref needs a branch or tag"
                NIBBLE_REF="$2"
                shift 2
                ;;
            *) args+=("$1"); shift ;;
        esac
    done
    command -v git >/dev/null 2>&1 \
        || die "git is required. Install it with your package manager (on macOS: xcode-select --install)."
    step "Fetching nibble ($NIBBLE_REF)"
    if [ -f "$NIBBLE_SRC_DIR/$MANAGED_MARKER" ]; then
        git -C "$NIBBLE_SRC_DIR" remote set-url origin "$NIBBLE_REPO_URL"
        git -C "$NIBBLE_SRC_DIR" fetch --quiet --depth 1 origin "$NIBBLE_REF" \
            || die "could not fetch $NIBBLE_REF from $NIBBLE_REPO_URL"
        git -C "$NIBBLE_SRC_DIR" checkout --quiet --force FETCH_HEAD \
            || die "could not check out $NIBBLE_REF in $NIBBLE_SRC_DIR"
    elif [ -e "$NIBBLE_SRC_DIR" ]; then
        die "$NIBBLE_SRC_DIR exists and was not created by this installer, so it is left alone; move it away, or set NIBBLE_SRC_DIR to a new directory (to install a clone you work in, run its ./install.sh)"
    else
        mkdir -p "$(dirname "$NIBBLE_SRC_DIR")"
        git clone --quiet --depth 1 --branch "$NIBBLE_REF" "$NIBBLE_REPO_URL" "$NIBBLE_SRC_DIR" \
            || die "could not clone $NIBBLE_REF from $NIBBLE_REPO_URL"
    fi
    # (Re)written on every fetch: it marks the checkout as the installer's
    # and records the ref, for the hints of a later direct run.
    printf '%s\nref=%s\n' "# Cloned by nibble's install.sh; uninstall.sh deletes this checkout." \
        "$NIBBLE_REF" >"$NIBBLE_SRC_DIR/$MANAGED_MARKER"
    is_nibble_checkout "$NIBBLE_SRC_DIR" || die "$NIBBLE_REPO_URL ($NIBBLE_REF) is not a nibble repository"
    commit="$(git -C "$NIBBLE_SRC_DIR" rev-parse --short HEAD)"
    ok "$NIBBLE_REF at $commit in $NIBBLE_SRC_DIR"
    # The installer below prints how to run it again; it needs the same
    # source and ref for that. _NIBBLE_FETCHED_REF tells it the ref was
    # really checked out, rather than set by hand.
    _NIBBLE_FETCHED_REF="$NIBBLE_REF"
    export NIBBLE_REPO_URL NIBBLE_REF NIBBLE_SRC_DIR _NIBBLE_FETCHED_REF
    # stdin is this script's pipe; give the installer the terminal instead so
    # its prompts work, or nothing when there is no terminal.
    if (exec </dev/tty) 2>/dev/null; then
        exec bash "$NIBBLE_SRC_DIR/install.sh" ${args[@]+"${args[@]}"} </dev/tty
    fi
    exec bash "$NIBBLE_SRC_DIR/install.sh" ${args[@]+"${args[@]}"} </dev/null
}

REPO_DIR="$(script_dir)"
# One line, so a pipe that broke mid-download can't run half the installer.
if [ -z "$REPO_DIR" ]; then fetch_and_install "$@"; fi
# Run as a file, it installs the tree it is in, whatever the package is
# called (a fork may rename it), but never something that isn't a crate.
[ -f "$REPO_DIR/Cargo.toml" ] \
    || die "$REPO_DIR is not a nibble checkout; run install.sh from one, or install with: $ONE_LINE"
# A ref only means something when the one-command install fetched it.
if [ -n "$REF_FROM_ENV" ] && [ "${_NIBBLE_FETCHED_REF:-}" != "$NIBBLE_REF" ]; then
    die "NIBBLE_REF only applies to the one-command install; in a checkout, check out the ref and re-run"
fi

# How to run this installer again, for the hints below: the one-command form
# for the checkout it manages, this clone's install.sh for any other.
if [ -f "$REPO_DIR/$MANAGED_MARKER" ]; then
    # Run directly rather than by the bootstrap, the checkout itself says
    # where it is and where it came from.
    NIBBLE_SRC_DIR="$REPO_DIR"
    if [ -z "${_NIBBLE_FETCHED_REF:-}" ]; then
        NIBBLE_REPO_URL="$(git -C "$REPO_DIR" remote get-url origin 2>/dev/null || echo "$NIBBLE_REPO_URL")"
        RECORDED_REF="$(sed -n 's/^ref=//p' "$REPO_DIR/$MANAGED_MARKER")"
        NIBBLE_REF="${RECORDED_REF:-$NIBBLE_REF}"
    fi
    rerun_with() { one_command "$@"; }
elif [ "$(pwd)" = "$REPO_DIR" ]; then
    rerun_with() { echo "./install.sh${1:+ $*}"; }
else
    rerun_with() { echo "$(printf '%q' "$REPO_DIR/install.sh")${1:+ $*}"; }
fi
RERUN="$(rerun_with)"

# Build and install from the checkout itself: cargo and rustup read
# rust-toolchain.toml and .cargo/config.toml from the current directory up,
# so starting from another project would build with its settings. Paths
# given on the command line are taken from where the installer was started.
CALLER_DIR="$(pwd)"
cd "$REPO_DIR"

# ── Parse flags ───────────────────────────────────────────────────────────────
RUN_BROWSER=false
REBUILD_IMAGE=false
RECOVER_ZIP=""

while [ $# -gt 0 ]; do
    case "$1" in
        --browser)    RUN_BROWSER=true; shift ;;
        --no-pi-roam) NIBBLE_SKIP_PI_ROAM=1; shift ;;
        --no-vert)    NIBBLE_SKIP_VERT=1; shift ;;
        --ref)        die "--ref only applies to the one-command install; in a checkout, check out the ref and re-run" ;;
        --rebuild)    REBUILD_IMAGE=true; shift ;;
        --recover)
            if [ -z "${2:-}" ] || [ "${2#-}" != "$2" ]; then
                die "--recover requires a path to a backup zip file"
            fi
            case "$2" in
                /*) RECOVER_ZIP="$2" ;;
                *) RECOVER_ZIP="$CALLER_DIR/$2" ;;
            esac
            shift 2
            ;;
        *) die "Unknown argument: $1" ;;
    esac
done

echo -e "${BOLD}=== Nibble — Install / Upgrade ===${NC}"
echo ""
echo "  Flags: --browser        set up Chromium CDP integration for agents"
echo "         --rebuild        force rebuild the sandbox container image"
echo "         --no-pi-roam     skip installing Pi Roam and its plugins"
echo "         --no-vert        skip installing or updating vert"
echo "         --recover        restore from a backup zip after install"
echo "         --ref REF        branch or tag to install (one-command install only)"
echo ""
[ "$REBUILD_IMAGE" = true ] && echo -e "  ${YELLOW}--rebuild${NC}: sandbox image will be rebuilt from scratch"
if [ -n "$RECOVER_ZIP" ]; then
    echo -e "  ${YELLOW}--recover${NC}: will restore from $RECOVER_ZIP after install"
fi

# ── 1. Prerequisites ──────────────────────────────────────────────────────────
step "Checking prerequisites"

# ---- C compiler / linker -----------------------------------------------------
if command -v cc >/dev/null 2>&1; then
    ok "cc ($(cc --version | head -n1))"
else
    warn "cc (C compiler / linker) not found — attempting to install..."
    if [ "$(uname -s)" = "Darwin" ]; then
        die "cc not found. Install Xcode Command Line Tools:  xcode-select --install"
    elif command -v apt-get >/dev/null 2>&1; then
        sudo apt-get update -qq && sudo apt-get install -y build-essential \
            || die "Failed to install build-essential via apt-get."
    elif command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y gcc gcc-c++ make \
            || die "Failed to install gcc via dnf."
    elif command -v pacman >/dev/null 2>&1; then
        sudo pacman -S --noconfirm base-devel \
            || die "Failed to install base-devel via pacman."
    else
        die "Cannot auto-install cc. Install a C compiler/toolchain manually."
    fi
    ok "cc installed"
fi

# ---- Rust / cargo ------------------------------------------------------------
# Source rustup env if cargo is not yet on PATH (common in non-login shells
# inside sandboxes where ~/.cargo/bin isn't added automatically).
if ! command -v cargo >/dev/null 2>&1; then
    for _rustup_env in \
        "$HOME/.cargo/env" \
        "$HOME/.nibble/cache/rustup/env" \
        "$HOME/.rustup/env"
    do
        # shellcheck source=/dev/null
        [ -f "$_rustup_env" ] && source "$_rustup_env" && break
    done
    # Also try well-known toolchain bin paths
    for _cargo_dir in \
        "$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin" \
        "$HOME/.nibble/cache/rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin"
    do
        [ -x "$_cargo_dir/cargo" ] && export PATH="$_cargo_dir:$PATH" && break
    done
fi

if ! command -v cargo >/dev/null 2>&1; then
    warn "cargo not found — installing Rust via rustup..."
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable
    # Re-source so cargo is available in the current shell
    # shellcheck source=/dev/null
    [ -f "$HOME/.cargo/env" ] && source "$HOME/.cargo/env"
    for _cargo_dir in \
        "$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin" \
        "$HOME/.nibble/cache/rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin"
    do
        [ -x "$_cargo_dir/cargo" ] && export PATH="$_cargo_dir:$PATH" && break
    done
fi
command -v cargo >/dev/null 2>&1 || die "cargo still not found after installation. Open a new terminal or re-source ~/.cargo/env and try again."
ok "cargo ($(cargo --version))"

# ---- jq ----------------------------------------------------------------------
if command -v jq >/dev/null 2>&1; then
    ok "jq found"
else
    warn "jq not found — attempting to install..."
    if [ "$(uname -s)" = "Darwin" ]; then
        if command -v brew >/dev/null 2>&1; then
            brew install jq || die "Failed to install jq via brew."
        else
            die "jq not found and Homebrew not available. Install jq manually: https://jqlang.github.io/jq/download/"
        fi
    elif command -v apt-get >/dev/null 2>&1; then
        sudo apt-get update -qq && sudo apt-get install -y jq \
            || die "Failed to install jq via apt-get."
    elif command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y jq \
            || die "Failed to install jq via dnf."
    elif command -v pacman >/dev/null 2>&1; then
        sudo pacman -S --noconfirm jq \
            || die "Failed to install jq via pacman."
    else
        die "Cannot auto-install jq. Visit https://jqlang.github.io/jq/download/"
    fi
    ok "jq installed"
fi

# ── Podman (required for sandbox) ─────────────────────────────────────────────
if command -v podman >/dev/null 2>&1; then
    ok "podman ($(podman --version))"
else
    warn "podman not found — attempting to install…"
    if command -v apt-get >/dev/null 2>&1; then
        sudo apt-get update -qq && sudo apt-get install -y podman \
            || die "Failed to install podman via apt-get. Install manually: https://podman.io/docs/installation"
    elif command -v dnf >/dev/null 2>&1; then
        sudo dnf install -y podman \
            || die "Failed to install podman via dnf."
    elif command -v pacman >/dev/null 2>&1; then
        sudo pacman -S --noconfirm podman \
            || die "Failed to install podman via pacman."
    elif command -v brew >/dev/null 2>&1; then
        brew install podman \
            || die "Failed to install podman via brew."
    else
        die "Cannot auto-install podman. Visit https://podman.io/docs/installation"
    fi
    ok "podman installed ($(podman --version))"
fi

# Warn if podman is not in rootless mode (not a hard failure)
PODMAN_ROOTLESS=$(podman info --format '{{.Host.Security.Rootless}}' 2>/dev/null || echo "unknown")
if [ "$PODMAN_ROOTLESS" = "true" ]; then
    ok "podman running rootless (good)"
else
    warn "podman is NOT rootless. For better security configure rootless mode:"
    warn "  https://github.com/containers/podman/blob/main/docs/tutorials/rootless_tutorial.md"
fi

mkdir -p "$BIN_DIR" "$WRAPPERS_DIR"

# ── 2. Build ──────────────────────────────────────────────────────────────────
step "Building release binaries"

cargo build --release --manifest-path "$REPO_DIR/Cargo.toml" \
    || die "Cargo build failed"

ok "Build succeeded (host binary)"

# Also build a statically linked musl binary for use inside sandbox containers.
# The host binary is linked against the host glibc which may not be available
# inside the container (e.g. Arch host vs Debian container).
if [ "$(uname -s)" = "Darwin" ]; then
    warn "musl static build is not supported on macOS — skipping nibble-musl"
    warn "Container hooks will rely on the host binary (this may work if glibc matches)."
elif command -v musl-gcc >/dev/null 2>&1; then
    RUSTFLAGS="-C target-feature=+crt-static" \
        cargo build --release \
            --manifest-path "$REPO_DIR/Cargo.toml" \
            --target x86_64-unknown-linux-musl \
        && cp "$REPO_DIR/target/x86_64-unknown-linux-musl/release/nibble" \
              "$BIN_DIR/nibble-musl.new" \
        && chmod +x "$BIN_DIR/nibble-musl.new" \
        && mv -f "$BIN_DIR/nibble-musl.new" "$BIN_DIR/nibble-musl" \
        && ok "nibble-musl (static, for containers)" \
        || warn "musl build failed — in-container hooks won't have a working nibble binary"
else
    warn "musl-gcc not found — skipping static build (install: sudo pacman -S musl)"
    warn "In-container hooks won't have a working nibble binary until this is built."
    warn "After installing musl, re-run: $RERUN"
fi

# ── 3. Install binaries ───────────────────────────────────────────────────────
step "Installing binaries to $BIN_DIR"

# Stop the long-running services so the binary can be overwritten. The web
# UI is restarted unconditionally further down (5d); the daemons only if
# they were running.
RESTART_AFTER_UPGRADE=()
for svc in nibble-web nibble-quota-watch nibble-rc nibble-cron; do
    systemctl --user is-active --quiet "$svc.service" 2>/dev/null || continue
    if command -v timeout >/dev/null 2>&1; then
        timeout 5 systemctl --user stop "$svc.service" 2>/dev/null || true
    else
        systemctl --user stop --no-block "$svc.service" 2>/dev/null || true
        sleep 2
        systemctl --user kill --signal=SIGKILL "$svc.service" 2>/dev/null || true
    fi
    ok "Stopped $svc.service for upgrade"
    [ "$svc" = nibble-web ] || RESTART_AFTER_UPGRADE+=("$svc")
done

cp "$REPO_DIR/target/release/nibble" "$BIN_DIR/nibble.new"
chmod +x "$BIN_DIR/nibble.new"
mv -f "$BIN_DIR/nibble.new" "$BIN_DIR/nibble"
ok "nibble"


# Restart services that were running before.

for svc in "${RESTART_AFTER_UPGRADE[@]}"; do
    if systemctl --user start "$svc.service" 2>/dev/null; then
        ok "Restarted $svc.service"
    else
        warn "Could not restart $svc.service"
    fi
done

# Warn if BIN_DIR is not on PATH
if ! echo "$PATH" | tr ':' '\n' | grep -qx "$BIN_DIR"; then
    warn "$BIN_DIR is not in your PATH. Add to your ~/.zshrc or ~/.bashrc:"
    warn "  export PATH=\"\$HOME/.local/bin:\$PATH\""
fi

# ── 4. Install wrappers ───────────────────────────────────────────────────────
step "Installing wrappers to $WRAPPERS_DIR"

for w in claude pi omp; do
    if [ -f "$REPO_DIR/wrappers/$w-wrapper" ]; then
        cp "$REPO_DIR/wrappers/$w-wrapper" "$WRAPPERS_DIR/$w-wrapper"
        chmod +x "$WRAPPERS_DIR/$w-wrapper"
        ok "$w-wrapper"
    fi
done

# ── 4a. Install skills ────────────────────────────────────────────────────────
# Skills are installed to ~/.claude/skills/ (Claude Code),
# ~/.nibble/skills/ (internal), and ~/.pi/agent/skills/ (Pi harness).
# Existing files are overwritten so updates always propagate.
install_skill() {
    local src_dir="$1"
    local dest_dir="$2"
    local skill_name
    skill_name="$(basename "$src_dir")"
    local dest="$dest_dir/$skill_name"
    # Copy the whole skill directory (SKILL.md plus references/, scripts/, assets/)
    # so on-demand reference files and helper scripts ship to sandboxes.
    rm -rf "$dest"
    cp -r "$src_dir" "$dest"
    ok "skill: $skill_name → $dest/"
}

CLAUDE_SKILLS_DIR="$HOME/.claude/skills"
NIBBLE_SKILLS_DIR="$HOME/.nibble/skills"
PI_SKILLS_DIR="$HOME/.pi/agent/skills"
mkdir -p "$CLAUDE_SKILLS_DIR" "$NIBBLE_SKILLS_DIR"

for skill_dir in "$REPO_DIR/skills"/*/; do
    [ -d "$skill_dir" ] || continue
    install_skill "$skill_dir" "$CLAUDE_SKILLS_DIR"
    install_skill "$skill_dir" "$NIBBLE_SKILLS_DIR"
    if [ -d "$PI_SKILLS_DIR" ] || [ -d "$HOME/.pi" ]; then
        mkdir -p "$PI_SKILLS_DIR"
        install_skill "$skill_dir" "$PI_SKILLS_DIR"
    fi
done

# Remove skills that were deleted from the repo.
# Targeted (not a blanket purge) so third-party skills in ~/.claude/skills are kept.
for stale in factory-pipeline factory-spec factory-verify factory-qa-gate factory-lessons fable5-emulation; do
    for dest in "$CLAUDE_SKILLS_DIR" "$NIBBLE_SKILLS_DIR" "$PI_SKILLS_DIR"; do
        [ -d "$dest/$stale" ] && rm -rf "${dest:?}/$stale" && ok "removed stale skill: $stale"
    done
done
if [ ! -d "$HOME/.pi" ]; then
    warn "$HOME/.pi/ not found — skills staged in $HOME/.nibble/skills/ only"
fi

# ── 4b. Install Pi extensions ─────────────────────────────────────────────────
# Nibble-managed Pi extensions live in pi-extensions/ and are installed to
# ~/.pi/agent/extensions/ and ~/.nibble/extensions/ for use by agents.
NIBBLE_EXT_DIR="$HOME/.nibble/extensions"
PI_EXT_DIR="$HOME/.pi/agent/extensions"
mkdir -p "$NIBBLE_EXT_DIR"
for ext_file in "$REPO_DIR/pi-extensions/"*.ts; do
    [ -f "$ext_file" ] || continue
    ext_name="$(basename "$ext_file")"
    cp "$ext_file" "$NIBBLE_EXT_DIR/$ext_name"
    ok "pi extension: $ext_name → ~/.nibble/extensions/"
    if [ -d "$PI_EXT_DIR" ] || [ -d "$HOME/.pi" ]; then
        mkdir -p "$PI_EXT_DIR"
        if [ -L "$PI_EXT_DIR/$ext_name" ]; then
            rm -f "$PI_EXT_DIR/$ext_name"
        fi
        cp "$ext_file" "$PI_EXT_DIR/$ext_name"
        ok "pi extension: $ext_name → ~/.pi/agent/extensions/ (copy)"
    fi
    # omp (oh-my-pi) reads extensions from its own config root; mirror them
    # there so omp sandboxes get the same nibble integration.
    OMP_EXT_DIR="$HOME/.omp/agent/extensions"
    if [ -d "$OMP_EXT_DIR" ] || [ -d "$HOME/.omp" ]; then
        mkdir -p "$OMP_EXT_DIR"
        if [ -L "$OMP_EXT_DIR/$ext_name" ]; then
            rm -f "$OMP_EXT_DIR/$ext_name"
        fi
        cp "$ext_file" "$OMP_EXT_DIR/$ext_name"
        ok "pi extension: $ext_name → ~/.omp/agent/extensions/ (copy)"
    fi
done
if [ ! -d "$HOME/.pi" ]; then
    warn "$HOME/.pi/ not found — extensions staged in $HOME/.nibble/extensions/ only"
    warn "  (will be installed automatically when you spawn a Pi sandbox)"
fi

# ── 4b-vert. vert ─────────────────────────────────────────────────────────────
# Reads changes and pull requests: Alt v opens it, and the Pull requests app in
# Pi Roam gets its data from it. vert's own installer builds or updates it, and
# leaves the working binary alone when it can't.
install_vert() {
    [ "${NIBBLE_SKIP_VERT:-0}" != 1 ] || {
        warn "Skipping vert (NIBBLE_SKIP_VERT=1)"
        return 0
    }
    local url="https://raw.githubusercontent.com/adlrocha/vert/main/install.sh" script
    # Downloaded whole before it runs: half a script must not.
    if ! script="$(curl -fsSL --retry 2 "$url")"; then
        warn "Could not download vert's installer; later, run: curl -fsSL $url | bash"
        return 0
    fi
    if VERT_BIN_DIR="$BIN_DIR" bash -c "$script" vert-install </dev/null; then
        ok "vert → $BIN_DIR/vert"
    else
        warn "Could not install vert; later, run: curl -fsSL $url | bash"
    fi
}
install_vert

# ── 4b-roam. Pi Roam plugin ───────────────────────────────────────────────────
# Starts the supervised server at boot on Linux without owning device-specific
# networking. Only nibble-marked units are refreshed; device settings belong in
# drop-ins, and a pre-existing unmarked unit is never rewritten.
install_roam_boot_service() {
    local roam="$1" unit_dir unit unit_tmp write roam_exec service_enabled=0
    local marker='# Managed by nibble; put device-specific settings in pi-roam.service.d/*.conf.'
    local env_name env_value env_line service_env=""
    [ "$(uname -s)" = Linux ] || return 0
    if ! command -v systemctl &>/dev/null || ! systemctl --user show-environment &>/dev/null; then
        warn "Pi Roam will not start automatically after a reboot: no Linux user systemd manager is available"
        return 0
    fi

    unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    unit="$unit_dir/pi-roam.service"
    write=0
    if [ ! -e "$unit" ] && [ ! -L "$unit" ]; then
        write=1
    elif [ -f "$unit" ] && [ ! -L "$unit" ] && grep -qF "$marker" "$unit"; then
        write=1
    fi
    if [ "$write" = 1 ]; then
        # systemd parses ExecStart itself: quote the executable and escape its
        # substitutions, rather than using the shell's quoting rules.
        roam_exec="${roam//\\/\\\\}"
        roam_exec="${roam_exec//\"/\\\"}"
        roam_exec="${roam_exec//\$/\$\$}"
        roam_exec="${roam_exec//%/%%}"
        # Environment= has no $ expansion, but does unquote backslashes and
        # expand specifiers. Keep the service on the same paths as this install.
        for env_name in PATH XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME; do
            if [ "$env_name" = PATH ]; then env_value="$PATH"; else env_value="${!env_name:-}"; fi
            [ -n "$env_value" ] || continue
            env_value="${env_value//\\/\\\\}"
            env_value="${env_value//\"/\\\"}"
            env_value="${env_value//%/%%}"
            printf -v env_line 'Environment="%s=%s"\n' "$env_name" "$env_value"
            service_env+="$env_line"
        done
        unit_tmp="$unit.nibble-install"
        if mkdir -p "$unit_dir" && cat >"$unit_tmp" <<EOF && mv "$unit_tmp" "$unit"
$marker
[Unit]
Description=Pi Roam personal server

[Service]
Type=oneshot
RemainAfterExit=yes
$service_env# Pi Roam's own supervisor restarts the server after a crash.
ExecStart="$roam_exec" start
ExecStop="$roam_exec" stop
TimeoutStartSec=120

[Install]
WantedBy=default.target
EOF
        then
            ok "pi roam: boot service installed at $unit"
        else
            rm -f "$unit_tmp" || warn "Could not remove temporary Pi Roam unit at $unit_tmp"
            warn "Could not install Pi Roam's boot service; it will only run until this device restarts"
            return 0
        fi
    fi

    if systemctl --user daemon-reload &>/dev/null \
        && systemctl --user enable --now pi-roam.service &>/dev/null; then
        service_enabled=1
        ok "pi roam: boot service enabled"
    else
        warn "Could not enable Pi Roam's boot service; run: systemctl --user enable --now pi-roam.service"
    fi
    if command -v loginctl &>/dev/null \
        && loginctl enable-linger "${USER:-$(id -un)}" &>/dev/null; then
        [ "$service_enabled" = 0 ] || ok "pi roam: starts at boot without waiting for a login"
    else
        warn "Could not start Pi Roam before login; run: loginctl enable-linger ${USER:-$(id -un)}"
    fi
}

# Copies every Pi Roam conversation to ~/.nibble/sessions/roam, where nibble
# searches and backs up sessions. Every Pi of this machine loads the plugins in
# this folder. Pi Roam's agents get nibble's skills too, so they can search
# past sessions and memory.
install_roam_plugin() {
    [ "${NIBBLE_SKIP_PI_ROAM:-0}" != 1 ] || {
        warn "Skipping Pi Roam and its nibble plugins (NIBBLE_SKIP_PI_ROAM=1)"
        return 0
    }
    local roam version installed node_ok
    # The version nibble's plugins are tested with.
    version="$(jq -r '.devDependencies["@earendil-works/pi-roam"]' "$REPO_DIR/pi-roam/nibble-sessions/package.json")"
    roam="$(command -v pi-roam 2>/dev/null || true)"
    if [ -z "$roam" ]; then
        if ! command -v node &>/dev/null || ! command -v npm &>/dev/null; then
            warn "Pi Roam needs Node 26.15.1+ and npm; install them, then rerun nibble's installer"
            return 0
        fi
        node_ok="$(node -e 'const [a,b,c]=process.versions.node.split(".").map(Number); console.log(a>26||(a===26&&(b>15||(b===15&&c>=1))))' 2>/dev/null || echo false)"
        if [ "$node_ok" != true ]; then
            warn "Pi Roam needs Node 26.15.1+; upgrade Node, then rerun nibble's installer"
            return 0
        fi
        if npm install -g --prefix "$HOME/.local" "@earendil-works/pi-roam@$version"; then
            roam="$HOME/.local/bin/pi-roam"
            ok "pi roam: @earendil-works/pi-roam@$version → ~/.local/"
        else
            warn "Could not install Pi Roam; run: npm install -g --prefix ~/.local @earendil-works/pi-roam@$version"
            return 0
        fi
    else
        installed="$("$roam" --version 2>/dev/null || true)"
        # Not `sort -V`, which macOS may lack.
        if [ -n "$installed" ] && awk -v a="$installed" -v b="$version" 'BEGIN {
            split(a, x, /[.-]/); split(b, y, /[.-]/)
            for (i = 1; i <= 3; i++) if (x[i] + 0 != y[i] + 0) exit !(x[i] + 0 < y[i] + 0)
            exit 1
        }'; then
            warn "Pi Roam $installed is older than the $version nibble's plugins need; upgrade it, then run: pi-roam restart"
            warn "  npm install -g --prefix ~/.local @earendil-works/pi-roam@$version"
        fi
    fi
    # Pi Roam reads XDG_CONFIG_HOME everywhere but on macOS. uninstall.sh has the same rule.
    local config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/pi" plugin plugin_src plugin_name staged previous replaced recovery candidate
    [ "$(uname -s)" != Darwin ] || config_dir="$HOME/.config/pi"
    plugin="$config_dir/plugins/nibble-sessions"
    staged="$config_dir/plugins/.nibble-sessions.install"
    previous="$config_dir/plugins/.nibble-sessions.previous"
    replaced="$config_dir/plugins/.nibble-sessions.replaced.$$"
    # A previous rollback failure is recovered before anything else; an npm failure on this rerun still leaves it working.
    recovery=""
    if [ ! -e "$plugin" ]; then
        [ ! -e "$previous" ] || recovery="$previous"
        if [ -z "$recovery" ]; then
            for candidate in "$config_dir/plugins/.nibble-sessions.replaced."*; do
                [ ! -e "$candidate" ] || recovery="$candidate"
            done
        fi
        if [ -n "$recovery" ] && ! mv "$recovery" "$plugin"; then
            warn "Pi Roam's previous plugin is preserved at $recovery; restore it manually"
            return 0
        fi
    fi
    # Dependencies are installed and checked before the working copy is touched. Hidden staging folders are not
    # discovered as plugins, and every failure leaves the previous installation in place.
    if ! command -v npm &>/dev/null; then
        warn "Could not install the Pi Roam plugin's dependencies: npm is missing"
        return 0
    fi
    if ! mkdir -p "$config_dir/plugins"; then
        warn "Could not install the Pi Roam plugin in $config_dir/plugins; nibble won't see Pi Roam's sessions"
        return 0
    fi
    if ! rm -rf "$staged"; then
        warn "Could not clear Pi Roam's staging folders; the previous install was left alone"
        return 0
    fi
    if ! cp -r "$REPO_DIR/pi-roam/nibble-sessions/plugin" "$staged" \
        || ! cp "$REPO_DIR/pi-roam/nibble-sessions/package.json" "$REPO_DIR/pi-roam/nibble-sessions/package-lock.json" "$staged/" \
        || ! npm install --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund --prefix "$staged"; then
        rm -rf "$staged" || warn "Could not clear $staged"
        warn "Could not stage the Pi Roam plugin and its dependencies; the previous install was left alone"
        return 0
    fi
    # Pi Roam compares a lockfile with what npm installed, and this one lists development packages that aren't. With it,
    # a later change of package.json would wait for an install forever ("needs install").
    if ! rm -f "$staged/package-lock.json"; then
        rm -rf "$staged" || warn "Could not clear $staged"
        warn "Could not stage the Pi Roam plugin and its dependencies; the previous install was left alone"
        return 0
    fi
    # Both the last recovery copy and this upgrade's pre-upgrade copy stay until the staged move succeeds.
    if [ -e "$plugin" ] && ! mv "$plugin" "$replaced"; then
        rm -rf "$staged" || warn "Could not clear $staged"
        warn "Could not replace the Pi Roam plugin; the previous install was left alone"
        return 0
    fi
    if ! mv "$staged" "$plugin"; then
        if [ -e "$replaced" ]; then
            if mv "$replaced" "$plugin"; then
                warn "Could not replace the Pi Roam plugin; the previous install was restored"
            else
                warn "Pi Roam's previous plugin is preserved at $replaced; restore it manually"
            fi
        else
            warn "Could not replace the Pi Roam plugin; no previous install was available to restore"
        fi
        rm -rf "$staged" || warn "Could not clear $staged"
        return 0
    fi
    rm -rf "$previous" || warn "Pi Roam was upgraded, but its old copy remains at $previous"
    rm -rf "$replaced" || warn "Pi Roam was upgraded, but its pre-upgrade copy remains at $replaced"
    ok "pi roam plugin: nibble-sessions → $config_dir/plugins/"
    # The other plugins need no staging, and keep their development package outside the installed folder.
    for plugin_src in "$REPO_DIR"/pi-roam/*/plugin; do
        [ -f "$plugin_src/plugin.json" ] || continue
        plugin_name="$(basename "$(dirname "$plugin_src")")"
        [ "$plugin_name" != nibble-sessions ] || continue
        plugin="$config_dir/plugins/$plugin_name"
        if rm -rf "$plugin" && cp -r "$plugin_src" "$plugin"; then
            ok "pi roam plugin: $plugin_name → $config_dir/plugins/"
        else
            warn "Could not install the Pi Roam plugin $plugin_name in $config_dir/plugins"
        fi
    done
    command -v pdftotext &>/dev/null || warn "Link inbox can't read PDFs without pdftotext; install poppler"
    # The agents read skills from ~/.config/pi whatever XDG_CONFIG_HOME says.
    if [ ! -e "$HOME/.config/pi/skills" ] && [ ! -L "$HOME/.config/pi/skills" ]; then
        if mkdir -p "$HOME/.config/pi" && ln -s "$NIBBLE_SKILLS_DIR" "$HOME/.config/pi/skills"; then
            ok "pi roam skills: ~/.config/pi/skills → $NIBBLE_SKILLS_DIR"
        else
            warn "Could not link nibble's skills to ~/.config/pi/skills"
        fi
    fi
    install_roam_boot_service "$roam"
    if "$roam" status &>/dev/null; then
        if "$roam" apply >/dev/null; then
            ok "pi roam: plugins applied to the running server"
        else
            warn "Pi Roam did not take the plugins; run: pi-roam apply"
        fi
    elif "$roam"; then
        ok "pi roam: started with the nibble plugins"
    else
        warn "Pi Roam is installed but did not start; run: pi-roam"
    fi
}
install_roam_plugin

# ── 4b-ext. External Pi packages (npm/git) ───────────────────────────────────
# Same delivery model as the local *.ts extensions above (host ~/.pi/agent is
# bind-mounted into every sandbox), but these need `pi install`. Source of
# truth: pi-extensions/external-packages.txt. nibble also installs these
# in-container at spawn as a fallback (see [pi].extensions in config.toml).
EXTERNAL_MANIFEST="$REPO_DIR/pi-extensions/external-packages.txt"
if [ -f "$EXTERNAL_MANIFEST" ]; then
    if command -v pi >/dev/null 2>&1; then
        while IFS= read -r line || [ -n "$line" ]; do
            pkg="$(printf '%s' "${line%%#*}" | tr -d '[:space:]')"
            [ -z "$pkg" ] && continue
            if pi install "$pkg" >/dev/null 2>&1; then
                ok "pi package (host): $pkg → ~/.pi/agent"
            else
                warn "pi package (host): $pkg install failed (will retry at spawn)"
            fi
        done < "$EXTERNAL_MANIFEST"
    else
        warn "\`pi\` not on host PATH — external pi packages will install at spawn time"
    fi
fi

# ── 4c. Install Claude Code statusline ────────────────────────────────────────
# Always copy the script; only add the statusLine key to settings.json if one
# is not already configured (so custom statuslines aren't clobbered).
STATUSLINE_SCRIPT="$HOME/.claude/statusline-command.sh"
cp "$REPO_DIR/scripts/statusline-command.sh" "$STATUSLINE_SCRIPT"
chmod +x "$STATUSLINE_SCRIPT"
ok "statusline-command.sh → $STATUSLINE_SCRIPT"

if command -v jq >/dev/null 2>&1; then
    if [ -f "$CLAUDE_SETTINGS" ] && jq -e '.statusLine' "$CLAUDE_SETTINGS" >/dev/null 2>&1; then
        ok "statusLine already configured in settings.json — skipping"
    else
        # Merge statusLine into settings.json (create file if absent)
        STATUS_JSON=$(jq -n --arg cmd "bash \$HOME/.claude/statusline-command.sh" \
            '{statusLine: {type: "command", command: $cmd}}')
        if [ -f "$CLAUDE_SETTINGS" ]; then
            jq -s '.[0] * .[1]' "$CLAUDE_SETTINGS" <(echo "$STATUS_JSON") > "$CLAUDE_SETTINGS.tmp" \
                && mv "$CLAUDE_SETTINGS.tmp" "$CLAUDE_SETTINGS"
        else
            echo "$STATUS_JSON" > "$CLAUDE_SETTINGS"
        fi
        ok "statusLine configured in settings.json"
    fi
else
    warn "jq not found — could not configure statusLine in settings.json"
    warn "Add manually: { \"statusLine\": { \"type\": \"command\", \"command\": \"bash \$HOME/.claude/statusline-command.sh\" } }"
fi

# Check shell aliases
SHELL_RC=""
[ -f "$HOME/.zshrc" ]  && SHELL_RC="$HOME/.zshrc"
[ -f "$HOME/.bashrc" ] && [ -z "$SHELL_RC" ] && SHELL_RC="$HOME/.bashrc"

if [ -n "$SHELL_RC" ]; then
    MISSING_ALIASES=()
    grep -q "nibble/wrappers/claude-wrapper" "$SHELL_RC" 2>/dev/null || MISSING_ALIASES+=("claude")

    if [ ${#MISSING_ALIASES[@]} -eq 0 ]; then
        ok "Shell aliases already in $SHELL_RC"
    else
        warn "Add these aliases to $SHELL_RC and reload your shell:"
        for name in "${MISSING_ALIASES[@]}"; do
            warn "  alias ${name}='$WRAPPERS_DIR/${name}-wrapper'"
        done
        warn "  source $SHELL_RC"
    fi
else
    warn "Could not detect shell RC. Add aliases manually:"
    warn "  alias claude='$WRAPPERS_DIR/claude-wrapper'"
fi

# ── 5. Sandbox image ─────────────────────────────────────────────────────────
step "Building sandbox image"

SANDBOX_BUILD_ARGS=""
[ "$REBUILD_IMAGE" = true ] && SANDBOX_BUILD_ARGS="--rebuild"

if "$BIN_DIR/nibble" sandbox build $SANDBOX_BUILD_ARGS; then
    ok "Sandbox image ready: nibble-sandbox:latest"
else
    warn "Sandbox image build failed."
    if [ "$(uname -s)" = "Darwin" ]; then
        warn "On macOS podman runs in a VM; start it first: podman machine init && podman machine start"
    fi
    warn "Retry with: $(rerun_with --rebuild)"
fi

# ── 5b. Hermes sandbox image ──────────────────────────────────────────────────
# Hermes uses a separate image (nibble-hermes:latest) with Python + Hermes Agent.
# Build it lazily on first `nibble hermes init`, or eagerly here if podman is available.
if "$BIN_DIR/nibble" sandbox build --image nibble-hermes:latest $SANDBOX_BUILD_ARGS 2>/dev/null; then
    ok "Hermes sandbox image ready: nibble-hermes:latest"
else
    ok "Hermes image will be built on first 'nibble hermes init'"
fi

# Ensure SYSTEMD_DIR is defined before any service installation sections.
SYSTEMD_DIR="$HOME/.config/systemd/user"
mkdir -p "$SYSTEMD_DIR"

# ── 5a. Install systemd auto-resume service ───────────────────────────────────
cat > "$SYSTEMD_DIR/nibble-resume.service" << UNIT
[Unit]
Description=Nibble — resume sandbox agents after reboot
After=default.target

[Service]
Type=oneshot
ExecStart=$BIN_DIR/nibble sandbox resume --all
RemainAfterExit=yes

[Install]
WantedBy=default.target
UNIT

if systemctl --user daemon-reload 2>/dev/null; then
    systemctl --user enable nibble-resume.service 2>/dev/null \
        && ok "Auto-resume service enabled (nibble-resume.service)" \
        || warn "Could not enable auto-resume service. Enable manually: systemctl --user enable nibble-resume.service"
else
    warn "systemd user session not available. Auto-resume on reboot won't work."
fi

# ── 5c. Token-usage tracker (systemd-user timer) ─────────────────────────────
# Scans claude + pi session logs every 15 minutes and writes per-message
# token counts into ~/.nibble/tasks.db. Query with `nibble usage report`.
step "Installing token-usage tracker timer"

cat > "$SYSTEMD_DIR/nibble-usage.service" << UNIT
[Unit]
Description=Nibble — scan Claude/pi session logs for token usage
After=default.target

[Service]
Type=oneshot
ExecStart=$BIN_DIR/nibble usage scan
Environment=HOME=%h
UNIT

cat > "$SYSTEMD_DIR/nibble-usage.timer" << UNIT
[Unit]
Description=Run nibble usage scan every 15 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=15min
Unit=nibble-usage.service

[Install]
WantedBy=timers.target
UNIT

if systemctl --user daemon-reload 2>/dev/null; then
    systemctl --user enable --now nibble-usage.timer 2>/dev/null \
        && ok "Usage scan timer enabled (every 15 min)" \
        || warn "Could not enable nibble-usage.timer. Enable manually: systemctl --user enable --now nibble-usage.timer"
else
    warn "systemd user session not available. Run scans manually: nibble usage scan"
fi

# ── 5e. Quota auto-continue daemon ────────────────────────────────────────────
# Watches agent session transcripts for subscription quota errors and
# continues the tasks once the quota window resets (host + sandbox sessions;
# zellij keystroke for live panes, headless resume turn otherwise).
step "Installing quota auto-continue daemon"

mkdir -p "$HOME/.nibble/logs"
cat > "$SYSTEMD_DIR/nibble-quota-watch.service" << UNIT
[Unit]
Description=Nibble — auto-continue agents after subscription quota reset
After=default.target

[Service]
Type=simple
ExecStart=$BIN_DIR/nibble quota-watch
Restart=on-failure
RestartSec=30
Environment=HOME=%h
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
StandardOutput=append:%h/.nibble/logs/quota-watch.log
StandardError=append:%h/.nibble/logs/quota-watch.log

[Install]
WantedBy=default.target
UNIT

if systemctl --user daemon-reload 2>/dev/null; then
    systemctl --user enable --now nibble-quota-watch.service 2>/dev/null \
        && ok "Quota auto-continue daemon enabled (nibble-quota-watch.service)" \
        || warn "Could not enable nibble-quota-watch.service. Enable manually: systemctl --user enable --now nibble-quota-watch.service"
else
    warn "systemd user session not available. Run manually: nibble quota-watch"
fi

# ── 5e2. Slack remote control (nibble rc) ─────────────────────────────────────
# Relays agent sessions to and from Slack (see docs/rc.md). Enabled only once
# `nibble rc setup` has stored the Slack credentials; until then the unit is
# installed but left off. PATH and SHELL are taken from this install so
# sessions it starts find the same agents, podman and shell as your terminal.
step "Installing Slack remote-control daemon"

RC_SECRETS="${XDG_CONFIG_HOME:-$HOME/.config}/nibble/slack.env"
cat > "$SYSTEMD_DIR/nibble-rc.service" << UNIT
[Unit]
Description=Nibble — remote-control agent sessions from Slack
After=default.target network-online.target

[Service]
Type=simple
ExecStart=$BIN_DIR/nibble rc daemon
# Only the daemon is stopped on stop/restart/upgrade: the zellij session and
# mux watcher it may start in the background (and every agent in them) live
# on, as they would had you started them from a terminal.
KillMode=process
Restart=on-failure
RestartSec=30
Environment=HOME=%h
Environment="PATH=$BIN_DIR:$PATH"
Environment="SHELL=${SHELL:-/bin/sh}"
$( [ -n "${XDG_CONFIG_HOME:-}" ] && printf 'Environment="XDG_CONFIG_HOME=%s"' "$XDG_CONFIG_HOME" )
$( [ -n "${XDG_STATE_HOME:-}" ] && printf 'Environment="XDG_STATE_HOME=%s"' "$XDG_STATE_HOME" )
StandardOutput=append:%h/.nibble/logs/rc.log
StandardError=append:%h/.nibble/logs/rc.log

[Install]
WantedBy=default.target
UNIT

if systemctl --user daemon-reload 2>/dev/null; then
    if [ -f "$RC_SECRETS" ]; then
        systemctl --user enable nibble-rc.service 2>/dev/null || true
        systemctl --user restart nibble-rc.service 2>/dev/null \
            && ok "Slack remote control enabled (nibble-rc.service)" \
            || warn "Could not start nibble-rc.service. Check: nibble rc doctor"
    else
        ok "nibble-rc.service installed (off until set up: nibble rc setup, then systemctl --user enable --now nibble-rc)"
    fi
else
    warn "systemd user session not available. Run manually: nibble rc daemon"
fi

# ── 5e3. Scheduled jobs (nibble cron) ─────────────────────────────────────────
# Runs the jobs of registered repos (.nibble/cron/*.md) on their schedules,
# each as a headless session in the repo's sandbox (see docs/cron.md). With
# no repo registered it only idles. Its log stays out of ~/.nibble, which
# sandboxes can read.
step "Installing scheduled jobs daemon"

CRON_LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/nibble/cron"
mkdir -p "$CRON_LOG_DIR" && chmod 700 "$CRON_LOG_DIR"
# Optional: a systemd unit gets none of a shell's exports, so keys a sandbox
# it spawns needs (ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL, GITHUB_TOKEN, ...)
# go here. The leading `-` keeps a missing file from failing the unit.
CRON_ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/nibble/cron.env"
cat > "$SYSTEMD_DIR/nibble-cron.service" << UNIT
[Unit]
Description=Nibble — run scheduled jobs of registered repos
After=default.target network-online.target

[Service]
Type=simple
ExecStart=$BIN_DIR/nibble cron daemon
# Only the daemon is stopped on stop/restart/upgrade: a sandbox it started
# for a repo is that repo's sandbox, and lives on with any session in it.
KillMode=process
Restart=on-failure
RestartSec=30
Environment=HOME=%h
Environment="PATH=$BIN_DIR:$PATH"
$( [ -n "${XDG_CONFIG_HOME:-}" ] && printf 'Environment="XDG_CONFIG_HOME=%s"' "$XDG_CONFIG_HOME" )
$( [ -n "${XDG_STATE_HOME:-}" ] && printf 'Environment="XDG_STATE_HOME=%s"' "$XDG_STATE_HOME" )
EnvironmentFile=-$CRON_ENV_FILE
StandardOutput=append:$CRON_LOG_DIR/daemon.log
StandardError=append:$CRON_LOG_DIR/daemon.log

[Install]
WantedBy=default.target
UNIT

if systemctl --user daemon-reload 2>/dev/null; then
    systemctl --user enable nibble-cron.service 2>/dev/null || true
    systemctl --user restart nibble-cron.service 2>/dev/null \
        && ok "Scheduled jobs daemon enabled (nibble-cron.service)" \
        || warn "Could not start nibble-cron.service. Check: systemctl --user status nibble-cron"
else
    warn "systemd user session not available. Run manually: nibble cron daemon"
fi

# ── 5f. Retire the nibble agents panel (earlier installs) ─────────────────────
# Earlier installs fed Omarchy's agents bar panel from nibble's own collectors
# (nibble-agent-usage, nibble-market) through a clone of the panel plugin.
# Omarchy 4.5+ ships collectors for the same subscriptions that write the same
# records, so on every refresh the two writers overwrote each other's quota.
# The stock omarchy.agents panel shows quota and token usage on its own; this
# sources the shared cleanup so installs and uninstalls stay in step. The
# installed copy lets a piped uninstaller use it later; a failed copy is only
# a warning because this install can source the checkout copy directly.
install_retirement_helper() {
    if cp "$REPO_DIR/scripts/retire-agents-panel.sh" "$BIN_DIR/nibble-retire-agents-panel.sh" 2>/dev/null; then
        return 0
    fi
    warn "Could not install $BIN_DIR/nibble-retire-agents-panel.sh; piped uninstalls will use the compatibility cleanup"
    return 0
}
install_retirement_helper
# shellcheck disable=SC1091
source "$REPO_DIR/scripts/retire-agents-panel.sh"
retire_agents_panel

# ── 5g. Pricing override stub ─────────────────────────────────────────────────
# `nibble usage pricing` reads overrides from ~/.nibble/pricing.toml; the
# bundled table covers common Claude models.
PRICING_DIR="$HOME/.nibble"
PRICING_FILE="$PRICING_DIR/pricing.toml"
if [ ! -f "$PRICING_FILE" ]; then
    mkdir -p "$PRICING_DIR"
    cat > "$PRICING_FILE" << 'PRICING'
# nibble usage pricing overrides — USD per 1M tokens.
# Bundled defaults exist for common Claude models; entries here override them.
# View the effective table with `nibble usage pricing`.
#
# Example:
# [anthropic."claude-opus-4-7"]
# input = 15.0
# output = 75.0
# cache_read = 1.50
# cache_write = 18.75
#
# Free providers (e.g. zai for glm-*) record cost=0 in pi logs by default.
# Add pricing here if you want to estimate what they'd cost on a paid plan.
PRICING
    ok "Pricing override stub written: $PRICING_FILE"
fi

# ── 5d. Web session inspector (systemd-user service) ────────────────────────
# Dark-mode browser UI for browsing/searching pi sessions, token stats and
# live tasks. Binds 0.0.0.0:7878 so it's reachable over Tailscale; a bearer
# token in ~/.nibble/web.env guards against hostile-LAN exposure.
step "Installing web session inspector"

WEB_ENV="$HOME/.nibble/web.env"
if [ ! -f "$WEB_ENV" ]; then
    if command -v openssl >/dev/null 2>&1; then
        WEB_TOKEN=$(openssl rand -hex 24)
    else
        WEB_TOKEN=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
    fi
    printf 'NIBBLE_WEB_TOKEN=%s\n' "$WEB_TOKEN" > "$WEB_ENV"
    chmod 600 "$WEB_ENV"
    ok "Generated web auth token: $WEB_ENV"
fi

cat > "$SYSTEMD_DIR/nibble-web.service" << UNIT
[Unit]
Description=Nibble Web — session inspector UI (port 7878)
After=network-online.target

[Service]
Type=simple
ExecStart=$BIN_DIR/nibble web
EnvironmentFile=-%h/.nibble/web.env
Restart=on-failure

[Install]
WantedBy=default.target
UNIT

if systemctl --user daemon-reload 2>/dev/null; then
    systemctl --user enable nibble-web.service 2>/dev/null || true
    systemctl --user restart nibble-web.service 2>/dev/null \
        && ok "Web session inspector running (nibble-web.service)" \
        || warn "Could not start nibble-web.service"
    WEB_TOKEN=$(cut -d= -f2- "$WEB_ENV")
    TS_IP=$(tailscale ip -4 2>/dev/null | head -1 || true)
    ok "  Local:    http://localhost:7878/?token=$WEB_TOKEN"
    [ -n "$TS_IP" ] && ok "  Tailnet:  http://$TS_IP:7878/?token=$WEB_TOKEN"
else
    warn "systemd user session not available. Start manually: nibble web"
fi

# ── 6. Claude Code hooks ──────────────────────────────────────────────────────
step "Installing Claude Code hooks"

mkdir -p "$HOME/.claude"

# Prune the discontinued Baselight MCP entry left behind by older installs.
if [ -f "$CLAUDE_SETTINGS" ] && command -v jq >/dev/null 2>&1 \
    && jq -e '.mcpServers.baselight' "$CLAUDE_SETTINGS" >/dev/null 2>&1; then
    jq 'del(.mcpServers.baselight)' "$CLAUDE_SETTINGS" > "$CLAUDE_SETTINGS.tmp" \
        && mv "$CLAUDE_SETTINGS.tmp" "$CLAUDE_SETTINGS" \
        && ok "Removed discontinued Baselight MCP entry from $CLAUDE_SETTINGS"
fi

bash "$REPO_DIR/scripts/setup-claude-hooks.sh"

# A running sandbox keeps the nibble binary it started with (mounted as a
# file), while its Claude sessions read the hooks just written; an older
# binary rejects their arguments, so that sandbox's status stops updating.
if command -v podman >/dev/null 2>&1; then
    RUNNING_SANDBOXES=$(podman ps --filter name=nibble- --format '{{.Names}}' 2>/dev/null || true)
    if [ -n "$RUNNING_SANDBOXES" ]; then
        warn "Restart these running sandboxes so they use the new nibble binary:"
        printf '    %s\n' $RUNNING_SANDBOXES
    fi
fi

# Slash commands nibble provides inside Claude Code (/nibble-rc).
mkdir -p "$HOME/.claude/commands"
for cmd_file in "$REPO_DIR/claude-commands/"*.md; do
    [ -f "$cmd_file" ] || continue
    cp "$cmd_file" "$HOME/.claude/commands/$(basename "$cmd_file")"
    ok "Claude command: /$(basename "$cmd_file" .md)"
done

# ── 6b. Zellij keybindings ───────────────────────────────────────────────────
# Alt-a opens the agents in this session; Alt-v splits the pane and opens vert on
# its repo. Written as a marked section inside config.kdl's keybinds block;
# re-running replaces it and never edits the user's own bindings.
step "Installing zellij keybindings"

if command -v zellij >/dev/null 2>&1; then
    "$BIN_DIR/nibble" keybinds --install \
        && ok "Alt a: agents, Alt v: vert (restart zellij if they don't fire)" \
        || warn "Could not install zellij keybindings. Run manually: nibble keybinds --install"
    command -v vert >/dev/null 2>&1 \
        || warn "vert not found; Alt v will show how to install it"
    # The always-on sidebar was replaced by Alt a: retire the layout older
    # versions wrote (backed up, replaced with zellij's stock bars).
    "$BIN_DIR/nibble" sidebar --uninstall \
        || warn "Could not retire the old sidebar layout. Run: nibble sidebar --uninstall"
else
    warn "zellij not found. Keybindings skipped; run later: nibble keybinds --install"
fi

# ── 7. Memory system setup ──────────────────────────────────────────────────
step "Setting up memory system"

MEMORY_DIR="$HOME/.nibble/memory"
NEEDS_SETUP=false

# Auto-initialize if directory doesn't exist yet
if [ ! -d "$MEMORY_DIR/.git" ]; then
    if "$BIN_DIR/nibble" memory reindex 2>/dev/null; then
        ok "Memory directory created and git-initialized"
    else
        warn "Could not auto-initialize memory dir"
    fi
fi

# Check current state
if [ -d "$MEMORY_DIR/.git" ]; then
    ok "memory directory initialized ($MEMORY_DIR)"

    # Quick stats
    MEM_COUNT=$(find "$MEMORY_DIR/memories" -name '*.md' 2>/dev/null | wc -l | tr -d ' ')
    LESSON_COUNT=$(find "$MEMORY_DIR/lessons" -name '*.md' 2>/dev/null | wc -l | tr -d ' ')
    ok "$MEM_COUNT memories, $LESSON_COUNT lessons"

    # Check if remote is wired
    MEM_REMOTE=$(git -C "$MEMORY_DIR" remote 2>/dev/null | head -1)
    if [ -n "$MEM_REMOTE" ]; then
        MEM_REMOTE_URL=$(git -C "$MEMORY_DIR" remote get-url "$MEM_REMOTE" 2>/dev/null)
        ok "sync remote: $MEM_REMOTE_URL"
    else
        NEEDS_SETUP=true
    fi
else
    NEEDS_SETUP=true
fi

if [ "$NEEDS_SETUP" = true ]; then
    echo ""
    warn "Memory system needs configuration."

    # Only offer interactive wizard when stdin is a terminal
    if [ -t 0 ]; then
        echo ""
        echo -n "  Launch setup wizard? [Y/n] "
        read -r answer
        case "$answer" in
            [Nn]* | [Nn][Oo] )
                echo ""
                echo "  Skipped. Run anytime:"
                echo -e "    ${BOLD}nibble memory config --setup${NC}"
                echo ""
                ;;
            * )
                echo ""
                "$BIN_DIR/nibble" memory config --setup
                ;;
        esac
    else
        echo ""
        echo "  Run the setup wizard:"
        echo -e "    ${BOLD}nibble memory config --setup${NC}"
        echo ""
        echo "  Or clone an existing memory repo:"
        echo "    git clone <your-repo-url> ~/.nibble/memory"
        echo ""
    fi
fi

# ── 8. Browser CDP integration (optional) ───────────────────────────────────
if [ "$RUN_BROWSER" = true ]; then
    step "Setting up Chromium CDP browser integration"

    # Install browser.sh to ~/.local/bin/browser
    mkdir -p "$BIN_DIR"
    cp "$REPO_DIR/scripts/browser.sh" "$BIN_DIR/browser"
    chmod +x "$BIN_DIR/browser"
    ok "browser → $BIN_DIR/browser"

    # Create persistent Chromium profile dir
    mkdir -p "$HOME/.nibble/chromium-profile"
    ok "Chromium profile dir: ~/.nibble/chromium-profile"

    # Add chromium-debug alias to shell RC
    BROWSER_ALIAS='alias chromium-debug='"'"'chromium --remote-debugging-port=9222 --user-data-dir=$HOME/.nibble/chromium-profile --no-first-run --no-default-browser-check'"'"
    SHELL_RC=""
    [ -f "$HOME/.zshrc" ]  && SHELL_RC="$HOME/.zshrc"
    [ -f "$HOME/.bashrc" ] && [ -z "$SHELL_RC" ] && SHELL_RC="$HOME/.bashrc"

    if [ -n "$SHELL_RC" ]; then
        if grep -q "chromium-debug" "$SHELL_RC" 2>/dev/null; then
            ok "chromium-debug alias already in $SHELL_RC"
        else
            echo "" >> "$SHELL_RC"
            echo "# nibble: Chromium CDP debug alias (added by install.sh --browser)" >> "$SHELL_RC"
            echo "$BROWSER_ALIAS" >> "$SHELL_RC"
            ok "chromium-debug alias added to $SHELL_RC"
            warn "Run 'source $SHELL_RC' or open a new terminal to activate the alias"
        fi
    else
        warn "Could not detect shell RC. Add this alias manually:"
        warn "  $BROWSER_ALIAS"
    fi

    # Add CDP curl permission to project settings if not present
    PROJ_SETTINGS="$REPO_DIR/.claude/settings.json"
    if [ -f "$PROJ_SETTINGS" ] && command -v jq >/dev/null 2>&1; then
        if jq -e '.permissions.allow // [] | map(select(test("localhost:9222"))) | length > 0' "$PROJ_SETTINGS" >/dev/null 2>&1; then
            ok "CDP curl permission already in .claude/settings.json"
        else
            jq '.permissions.allow += ["Bash(curl http://localhost:9222*)", "Bash(curl -s http://localhost:9222*)"]' \
                "$PROJ_SETTINGS" > "$PROJ_SETTINGS.tmp" \
                && mv "$PROJ_SETTINGS.tmp" "$PROJ_SETTINGS"
            ok "CDP curl permission added to .claude/settings.json"
        fi
    fi
else
    if [ -x "$BIN_DIR/browser" ]; then
        ok "Browser CDP integration already installed"
    else
        echo ""
        warn "Chromium CDP integration not set up. Enable with:"
        warn "  $(rerun_with --browser)"
    fi
fi

# ── 9. Recover from backup (optional) ───────────────────────────────────────
if [ -n "$RECOVER_ZIP" ]; then
    step "Recovering from backup"
    if [ ! -f "$RECOVER_ZIP" ]; then
        die "Backup file not found: $RECOVER_ZIP"
    fi
    "$BIN_DIR/nibble" import "$RECOVER_ZIP" \
        || die "Failed to import backup"
    ok "Restored from $RECOVER_ZIP"
fi

# ── 10. Done ───────────────────────────────────────────────────────────────────
echo ""
echo -e "${BOLD}${GREEN}Done!${NC} Restart Claude Code for hooks to take effect."
echo ""
echo "  Verify:      nibble --help"
echo "  Update:      $RERUN"
echo ""
echo -e "${BOLD}Sandbox usage:${NC}"
echo "  Start agent:  nibble sandbox spawn /path/to/repo"
echo "  List agents:  nibble sandbox list"
echo "  Attach:       nibble sandbox attach <task-id>"
echo "  Kill agent:   nibble sandbox kill <task-id>"
echo "  Watch:        nibble watch"
echo "  Rebuild img:  $(rerun_with --rebuild)"
echo ""
echo -e "${BOLD}Hermes usage:${NC}"
echo "  Start:        nibble hermes init"
echo "  Attach:       nibble hermes attach"
echo "  Mount repo:   nibble hermes mount /path/to/repo"
echo "  Unmount repo: nibble hermes unmount /path/to/repo"
echo "  List repos:   nibble hermes list"
echo "  Stop:         nibble hermes kill"
echo ""
echo -e "${BOLD}Memory usage:${NC}"
echo "  Config:       nibble memory config"
echo "  Write:        nibble memory write 'decision: chose Rust over Go'"
echo "  Search:       nibble memory search 'database decision'"
echo "  List:         nibble memory list"
echo "  Lessons:      nibble memory lessons"
echo "  Sync:         nibble memory sync"
echo ""
echo -e "${BOLD}Backup usage:${NC}"
echo "  Backup:       nibble backup"
echo "  Import:       nibble import <backup.zip>"
echo "  Recover:      $(rerun_with '--recover <backup.zip>')"
echo ""
