#!/usr/bin/env sh
set -eu

# Builds the separate AuraSolve Homework extension into extensions/aurasolve-homework/.
# Popup files stay as written. This only refreshes the bundled worker,
# the page scripts it injects, and the icons.
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
HW="$ROOT/extensions/aurasolve-homework"
ESBUILD="npx --yes esbuild@0.25.0"
FLAGS="--minify --legal-comments=none --target=chrome120 --log-level=warning"

cd "$ROOT"
mkdir -p "$HW/src/background" "$HW/src/content" "$HW/icons"
cp icons/icon-16.png icons/icon-32.png icons/icon-48.png icons/icon-128.png "$HW/icons/"

$ESBUILD src/background/worker.js --bundle --format=esm $FLAGS --outfile="$HW/src/background/worker.js"
$ESBUILD src/content/app.js --bundle --format=esm $FLAGS --outfile="$HW/src/content/app.js"
$ESBUILD src/content/canvas-mc.js $FLAGS --outfile="$HW/src/content/canvas-mc.js"
$ESBUILD src/content/gforms-solver.js $FLAGS --outfile="$HW/src/content/gforms-solver.js"
$ESBUILD src/content/bootstrap.js $FLAGS --outfile="$HW/src/content/bootstrap.js"
$ESBUILD src/content/region-pick.js $FLAGS --outfile="$HW/src/content/region-pick.js"
$ESBUILD src/content/command-panel.js $FLAGS --outfile="$HW/src/content/command-panel.js"

if grep -rqE "sk-[A-Za-z0-9_-]{20,}|OPENAI_API_KEY|INSTALL_SECRET|TUTOR_INSTRUCTIONS" "$HW/src"; then
  echo "Refusing to package: server-only text found in the homework extension." >&2
  exit 1
fi

printf 'AuraSolve Homework is ready in %s\n' "$HW"
