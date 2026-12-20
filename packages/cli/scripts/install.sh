#!/bin/sh
set -eu

if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(parseInt(process.versions.node) >= 22 ? 0 : 1)'; then
  echo "d4u requires Node.js 22 or newer." >&2
  exit 1
fi
command -v npm >/dev/null 2>&1 || { echo "d4u requires npm." >&2; exit 1; }

BASE_URL='__BASE_URL__'
BASE_URL=${D4U_CLI_DIST_URL:-"$BASE_URL"}
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' 0
trap 'exit 1' HUP INT TERM
TMP_TGZ="$TMP_DIR/release.tgz"
node -e '__DOWNLOAD__' "$BASE_URL" "$TMP_TGZ"
npm install -g "$TMP_TGZ"
d4u skill sync
echo "Installation complete. Run d4u login"
