#!/bin/sh
# A private copy of the local D1/KV/R2 state and a dev server on its own port, so a second agent or run can work without touching the shared
# .wrangler/state (and the e2e server on 5199).   scripts/dev-private.sh <name> <port>   (then it keeps running; stop it with Ctrl-C or kill)
# Run e2e against it with:  E2E_REUSE=1 E2E_PORT=<port> npm run e2e -- --feature <ids> --output /tmp/fd-<name>/results
# Feature screenshots:       npm run features -- shot <ids> --url http://localhost:<port> --out /tmp/fd-<name>/shots
name="${1:?name}"; port="${2:?port}"
dir="/tmp/fd-$name/state"
core="$(cd "$(dirname "$0")/.." && pwd)" || exit 1
# the repo npm runs in: this one, or the private repo that holds it as a submodule (its state and package.json are there)
cd "$(git -C "$core" rev-parse --show-superproject-working-tree 2>/dev/null | grep . || echo "$core")" || exit 1
rm -rf "/tmp/fd-$name" && mkdir -p "$dir/v3"
for d in d1 kv r2 ratelimit cache do; do [ -d ".wrangler/state/v3/$d" ] && cp -R ".wrangler/state/v3/$d" "$dir/v3/"; done
echo "private state in $dir, serving on http://localhost:$port"
FD_STATE_DIR="$dir" PORT="$port" exec npm run dev
