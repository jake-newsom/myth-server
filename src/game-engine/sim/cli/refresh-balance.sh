#!/bin/bash
# From myth-server: bash src/game-engine/sim/cli/refresh-balance.sh [shards] [games-per-shard]
# Reads the configured default catalog and regenerates the local admin snapshot.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
shards=${1:-4}
games=${2:-2000}
[[ "$shards" =~ ^[1-9][0-9]*$ && "$games" =~ ^[1-9][0-9]*$ ]] || exit 2
(( games % 2 == 0 )) || { echo "Choose an even number for mirrored matches." >&2; exit 2; }
mkdir -p .ai-sim
run=$(mktemp -d .ai-sim/balance.XXXXXXXX)
echo "Keeping inputs, logs and fitted values in $run"
export TS_NODE_TRANSPILE_ONLY=true
cli=src/game-engine/sim/cli
node -r ts-node/register "$cli/export-draft-pool.ts" --out "$run/pool.json"
pids=()
for ((i=1; i<=shards; i++)); do
  node -r ts-node/register "$cli/card-values.ts" --pool "$run/pool.json" --agent greedy \
    --games "$games" --seed "$((9300+i))" --out "$run/$i.jsonl" > "$run/$i.log" 2>&1 &
  pids+=("$!")
done
failed=0
for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
if (( failed )) || [[ $(cat "$run"/*.jsonl | wc -l) -ne $((shards*games)) ]]; then
  echo "Incomplete run. Inspect $run/*.log." >&2
  exit 1
fi
node -r ts-node/register "$cli/card-values.ts" --fit "$run" --pool "$run/pool.json" \
  --agent-label "Greedy AI (one move ahead)" --write "$run/balanceSim.ts"
cp "$run/balanceSim.ts" ../myth-tools/admin/admin-characters-ui/src/lib/balanceSim.ts
