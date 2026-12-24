#!/bin/sh
# Standalone SHA-256 verified installer for tsb (macOS & Linux).
set -eu

VERSION="${TSB_VERSION:-0.1.0}"
ROOT="${TSB_ROOT:-$HOME/.tsb}"
REPO="${TSB_REPO:-mjackson/tsb}"

OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS" in
  Darwin) platform="darwin" ;;
  Linux)  platform="linux" ;;
  *) echo "tsb installer: unsupported OS '$OS'" >&2; exit 1 ;;
esac

case "$ARCH" in
  arm64|aarch64) arch="arm64" ;;
  x86_64|amd64)  arch="x64" ;;
  *) echo "tsb installer: unsupported architecture '$ARCH'" >&2; exit 1 ;;
esac

if [ "$platform" = "darwin" ] && [ "$arch" = "x64" ]; then
  echo "tsb installer: darwin-x64 binaries are not currently published" >&2
  exit 1
fi

ARCHIVE="tsb-${VERSION}-${platform}-${arch}.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/v${VERSION}"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/tsb-install.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

echo "Downloading ${ARCHIVE}..."
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMP}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP}/SHA256SUMS.txt"

(
  cd "$TMP"
  grep "  ${ARCHIVE}\$" SHA256SUMS.txt > expected.sha256
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c expected.sha256
  else
    shasum -a 256 -c expected.sha256
  fi
)

mkdir -p "${TMP}/stage"
tar -xzf "${TMP}/${ARCHIVE}" -C "${TMP}/stage"
STAGE_DIR="${TMP}/stage/tsb-${VERSION}-${platform}-${arch}"

mkdir -p "$(dirname "$ROOT")"
rm -rf "${ROOT}.new"
mv "$STAGE_DIR" "${ROOT}.new"
rm -rf "$ROOT"
mv "${ROOT}.new" "$ROOT"

echo "Installed tsb ${VERSION} to ${ROOT}"
echo "Add to PATH: export PATH=\"${ROOT}/bin:\$PATH\""
"${ROOT}/bin/tsb" --version
