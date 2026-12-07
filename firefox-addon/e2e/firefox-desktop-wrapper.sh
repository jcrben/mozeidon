#!/bin/sh
set -eu
# Copied into the E2E scratch dir with an absolute firefox path baked in by
# tabs-load-screenshot-e2e.sh. Kept here as the documented launcher shape.
if [ -z "${MOZEIDON_E2E_FIREFOX_REAL:-}" ]; then
  echo "MOZEIDON_E2E_FIREFOX_REAL must be the extracted Firefox binary." >&2
  exit 2
fi
export MOZ_HEADLESS=1
export MOZ_HEADLESS_WIDTH=1920
export MOZ_HEADLESS_HEIGHT=1080
export GDK_SCALE=1
export GDK_DPI_SCALE=1
exec "$MOZEIDON_E2E_FIREFOX_REAL" -width 1920 -height 1080 "$@"
