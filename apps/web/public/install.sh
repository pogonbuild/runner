#!/bin/sh
set -eu

base="${POGON_DOWNLOAD_URL:-https://app.pogon.build/download/cli}"
dir="${POGON_INSTALL_DIR:-$HOME/.pogon/bin}"
version="${POGON_VERSION:-}"

fail() {
  printf 'pogon: %s\n' "$1" >&2
  exit 1
}

tilde() {
  case "$1" in
    "$HOME"/*) printf '%s/%s' "~" "${1#"$HOME"/}" ;;
    *) printf '%s' "$1" ;;
  esac
}

command -v curl >/dev/null 2>&1 ||
  fail "Installing pogon needs curl. Install curl and run this again."

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "pogon runs on macOS and Linux, not on $(uname -s)." ;;
esac

case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "pogon isn't built for $(uname -m). It runs on arm64 and x64." ;;
esac

if [ "$os-$arch" = darwin-x64 ] &&
  [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
  arch=arm64
fi
platform="$os-$arch"

if [ -z "$version" ]; then
  version="$(curl -fsSL "$base/latest")" ||
    fail "Couldn't get the latest version from $base. Check your connection and try again."
fi
version="${version#v}"
case "$version" in
  "" | *[!0-9.]*) fail "$version isn't a pogon version, like 0.1.9." ;;
esac

mkdir -p "$dir" || fail "Couldn't create $dir."
tmp="$dir/.pogon-install-$$"
trap 'rm -f "$tmp" "$tmp.sha256"' EXIT
trap 'exit 1' INT TERM

printf 'Downloading pogon %s for %s\n' "$version" "$platform"
curl -fSL --progress-bar "$base/$version/$platform" -o "$tmp" ||
  fail "Couldn't download pogon $version for $platform."
curl -fsSL "$base/$version/$platform.sha256" -o "$tmp.sha256" ||
  fail "Couldn't download the checksum for pogon $version."

if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp" | cut -d ' ' -f 1)"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$tmp" | cut -d ' ' -f 1)"
else
  fail "Checking the download needs sha256sum or shasum. Install one and run this again."
fi
expected="$(cut -d ' ' -f 1 "$tmp.sha256")"
[ "$actual" = "$expected" ] ||
  fail "The download doesn't match its checksum, so nothing was installed. Run this again, and if it keeps failing, email support@pogon.build."

chmod 755 "$tmp"
installed="$("$tmp" --version 2>/dev/null)" ||
  fail "pogon $version downloaded, but it doesn't run on this machine."
mv -f "$tmp" "$dir/pogon"
printf '\nInstalled %s at %s\n' "$installed" "$(tilde "$dir/pogon")"

case ":$PATH:" in
  *":$dir:"*) ;;
  *)
    shell="$(basename "${SHELL:-sh}")"
    line="export PATH=\"$dir:\$PATH\""
    updated=""
    add_line() {
      grep -Fqx "$line" "$1" 2>/dev/null || printf '\n%s\n' "$line" >>"$1" || return 0
      updated="${updated:+$updated, }$(tilde "$1")"
    }

    zshrc="${ZDOTDIR:-$HOME}/.zshrc"
    if [ "$shell" = zsh ] || [ -f "$zshrc" ]; then add_line "$zshrc"; fi
    if [ "$shell" = bash ] && [ ! -f "$HOME/.bashrc" ] && [ ! -f "$HOME/.bash_profile" ]; then
      if [ "$os" = darwin ]; then add_line "$HOME/.bash_profile"; else add_line "$HOME/.bashrc"; fi
    else
      if [ -f "$HOME/.bashrc" ]; then add_line "$HOME/.bashrc"; fi
      if [ -f "$HOME/.bash_profile" ]; then add_line "$HOME/.bash_profile"; fi
    fi
    fish="${XDG_CONFIG_HOME:-$HOME/.config}/fish"
    if [ "$shell" = fish ] || [ -d "$fish" ]; then
      mkdir -p "$fish/conf.d" &&
        printf 'fish_add_path -g "%s"\n' "$dir" >"$fish/conf.d/pogon.fish" &&
        updated="${updated:+$updated, }$(tilde "$fish/conf.d/pogon.fish")"
    fi

    if [ "$shell" = fish ]; then now="fish_add_path -g $dir"; else now="$line"; fi
    if [ -n "$updated" ]; then
      printf '\nAdded %s to your PATH in %s. Open a new terminal, or run:\n  %s\n' \
        "$(tilde "$dir")" "$updated" "$now"
    else
      printf '\nAdd %s to your PATH to run pogon:\n  %s\n' "$(tilde "$dir")" "$now"
    fi
    ;;
esac

printf '\nNext:\n'
printf '  pogon login              Connect this machine to your workspace\n'
printf '  pogon repo add <path>    Link a checkout Claude can work in\n'
printf '  pogon doctor             Check Claude Code, git and the login\n'
