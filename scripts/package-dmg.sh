#!/usr/bin/env bash
# Build Universal Pagey.app and package it as a compressed DMG with an
# Applications drag-to-install symlink.
#
#   ./scripts/package-dmg.sh [output.dmg]
set -euo pipefail

OUT="${1:-./Pagey.dmg}"
case "$OUT" in
  /*) ;;
  *) OUT="$(pwd)/$OUT" ;;
esac

cd "$(dirname "$0")/.."

./scripts/build.sh --universal

STAGE="$(mktemp -d)"
cleanup() {
  rm -rf "$STAGE"
}
trap cleanup EXIT

cp -R -p Pagey.app "$STAGE/Pagey.app"
xattr -cr "$STAGE/Pagey.app" 2>/dev/null || true
codesign --verify --deep --strict "$STAGE/Pagey.app"
ln -s /Applications "$STAGE/Applications"

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"
hdiutil create -volname "Pagey" -srcfolder "$STAGE" -ov -format UDZO -imagekey zlib-level=9 "$OUT"

ls -lh "$OUT"
