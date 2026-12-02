#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$PWD"
scratch="$(mktemp -d)"
server_pid=
cleanup() {
  if [[ -n "$server_pid" ]]; then
    kill -- "-$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
export XDG_CONFIG_HOME="$scratch/config"
export WRANGLER_SEND_METRICS=false
export CI=1
export npm_config_cache="${npm_config_cache:-${TMPDIR:-/tmp}/fundicao-npm-cache}"
origin="http://127.0.0.1:${B2B_TEST_PORT:-8788}"
wrangler=(npm exec --yes --package=wrangler@4.170.0 -- wrangler)

node --test tests/b2b-api.test.mjs
mkdir "$scratch/public"
cp -R assets css js revendedores produtos-para-tumulos index.html robots.txt sitemap.xml "$scratch/public/"
cp -R functions revendedores "$scratch/"
cd "$scratch"
cat > wrangler.json <<JSON
{
  "name": "fundicao-b2b-local-test",
  "compatibility_date": "2026-11-01",
  "pages_build_output_dir": "./public",
  "d1_databases": [{
    "binding": "B2B_DB",
    "database_name": "fundicao-b2b-local-test",
    "database_id": "00000000-0000-4000-8000-000000000001"
  }]
}
JSON

"${wrangler[@]}" d1 execute B2B_DB --local --persist-to "$scratch/state" --file "$repo/tests/fixtures/b2b-d1.sql"
setsid "${wrangler[@]}" pages dev --ip 127.0.0.1 --port "${B2B_TEST_PORT:-8788}" \
  --persist-to "$scratch/state" --binding B2B_ATTRIBUTION_ENABLED=true \
  --binding "B2B_ATTRIBUTION_ORIGIN=$origin" > "$scratch/pages.log" 2>&1 &
server_pid=$!
for ((attempt=1; attempt<=60; attempt++)); do
  if curl --noproxy '*' -fsS "$origin/revendedores/" -o /dev/null 2>/dev/null; then break; fi
  if ! kill -0 "$server_pid" 2>/dev/null || ((attempt == 60)); then
    cat "$scratch/pages.log"
    exit 1
  fi
  sleep 1
done

python3 "$repo/tests/b2b-browser.py" "$origin"
"${wrangler[@]}" d1 execute B2B_DB --local --persist-to "$scratch/state" --json \
  --command "SELECT COUNT(*) AS n FROM b2b_attributions WHERE gclid LIKE 'SYNTHETIC%' AND cta_source IN ('hero', 'mobile-sticky');" \
  > "$scratch/rows.json"
python3 - "$scratch/rows.json" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as output:
    records = json.load(output)
assert records[0]["results"] == [{"n": 4}], records
print("D1 local: 4 referências persistidas por requisições reais do Chromium")
PY
