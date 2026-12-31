#!/usr/bin/env bash
set -euo pipefail
target=${1:?}
RELEASE_NAME=$(cat "$RUNNER_TEMP/release/release-name")
[[ "$RELEASE_NAME" =~ ^[0-9]{8}-${GITHUB_SHA:0:7}-r${GITHUB_RUN_NUMBER}$ ]]
export RELEASE_NAME
if [[ "$target" == worker ]]; then
  cd "$GITHUB_WORKSPACE/apps/backend"
  mkdir "$RUNNER_TEMP/bundles"
  archive="$RUNNER_TEMP/bundles/worker.tar.gz"
  git diff --exit-code --quiet -- worker-runtime worker-build
  for entry in index migrate; do
    test -s "dist/worker/$entry.js"
    test -s "dist/worker/$entry.js.map"
  done
  test -f dist/worker/migrations/00000000000000_baseline_marker.sql
  tar -czf "$archive" dist/worker -C worker-runtime package.json package-lock.json
  tar -tzf "$archive" > "$RUNNER_TEMP/worker.files"
  if grep -Ev '^(dist/worker/((index|migrate)\.js(\.map)?|migrations/([0-9]{14}_[a-z0-9_]+\.sql)?)?|package(-lock)?\.json)$' "$RUNNER_TEMP/worker.files"; then
    echo "::error::Unexpected worker archive contents"
    exit 1
  fi
  digest=$(sha256sum "$archive")
  echo "sha256=${digest%% *}" >> "$GITHUB_OUTPUT"
  exit 0
fi
include=${INCLUDE_NM:?}
[[ "$include" == true || "$include" == false ]]
mkdir "$RUNNER_TEMP/bundles"
cd "$GITHUB_WORKSPACE/apps/$target"
files=(package.json package-lock.json)
case "$target" in
  backend)
    # check:shared verified the bundled src/shared copy of packages.
    files+=(.medusa/server src scripts medusa-config.* tsconfig.json instrumentation.ts)
    if [[ -d assets ]]; then files+=(assets); fi
    ;;
  web)
    files+=(.next public next.config.ts src/invoice-routes.mjs src/lib/preview-orders-path.ts src/lib/site-assets.ts)
    ;;
  admin)
    files+=(.next next.config.ts src/lib/base-path.ts)
    if [[ -d public ]]; then files+=(public); fi
    ;;
esac
if [[ "$include" == true ]]; then
  # Next loads typescript at startup to evaluate next.config.ts.
  if [[ "$target" != backend ]]; then
    mv node_modules/typescript "$RUNNER_TEMP/$target-typescript"
  fi
  NPM_CONFIG_CACHE="$RUNNER_TEMP/npm-$target" npm prune --omit=dev --no-save
  if [[ "$target" != backend ]]; then
    mv "$RUNNER_TEMP/$target-typescript" node_modules/typescript
  else
    test -x node_modules/.bin/medusa
  fi
  files+=(node_modules)
fi
git diff --exit-code --quiet -- package.json package-lock.json
python3 -B "$GITHUB_WORKSPACE/scripts/production_guard.py" package "$target"
archive="$RUNNER_TEMP/bundles/$target.tar.gz"
tar -czf "$archive" --exclude='.env*' --exclude='.next/cache' "${files[@]}" -C "$RUNNER_TEMP/revisions/$target" .d4u-revision.json
tar -tzf "$archive" > "$RUNNER_TEMP/$target.files"
if grep -E '(^|/)\.env|(^|/)\.next/cache(/|$)' "$RUNNER_TEMP/$target.files" > /dev/null; then
  echo "::error::Disallowed file in $target archive"
  exit 1
fi
if [[ "$target" == backend ]]; then
  if grep -E '(^|/)\.medusa/server/public/admin(/|$)' "$RUNNER_TEMP/$target.files" > /dev/null; then
    echo "::error::Disallowed .medusa/server/public/admin in backend archive"
    exit 1
  fi
fi
if [[ "$target" == web ]]; then
  for required in next.config.ts src/invoice-routes.mjs src/lib/preview-orders-path.ts src/lib/site-assets.ts; do
    grep -Fxq "$required" "$RUNNER_TEMP/$target.files" || { echo "::error::Missing $required in web archive"; exit 1; }
  done
fi
digest=$(sha256sum "$archive")
echo "sha256=${digest%% *}" >> "$GITHUB_OUTPUT"
