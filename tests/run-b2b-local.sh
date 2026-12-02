#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$PWD"
scratch="$(mktemp -d)"
server_pid=
rpc_pid=
cleanup() {
  for pid in "$server_pid" "$rpc_pid"; do
    if [[ -n "$pid" ]]; then
      kill -- "-$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  rm -rf -- "$scratch"
}
trap cleanup EXIT
export XDG_CONFIG_HOME="$scratch/config"
export WRANGLER_SEND_METRICS=false
export CI=1
export npm_config_cache="${npm_config_cache:-${TMPDIR:-/tmp}/fundicao-npm-cache}"
origin="http://127.0.0.1:${B2B_TEST_PORT:-8788}"
wrangler=(npm exec --yes --package=wrangler@4.170.0 -- wrangler)

node --test tests/*.test.mjs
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

cp -R "$repo/ops" "$scratch/"
cp "$repo/tests/fixtures/private-caller.mjs" "$scratch/"
cat > lookup.json <<'JSON'
{
  "name": "fundicao-crm-lookup-local",
  "main": "ops/b2b/private-worker.mjs",
  "compatibility_date": "2026-11-01",
  "workers_dev": false,
  "preview_urls": false,
  "vars": { "B2B_CRM_LOOKUP_ENABLED": "true" },
  "d1_databases": [{
    "binding": "B2B_DB",
    "database_name": "fundicao-b2b-local-test",
    "database_id": "00000000-0000-4000-8000-000000000001"
  }]
}
JSON
cat > executor.json <<'JSON'
{
  "name": "fundicao-crm-executor-local",
  "main": "ops/b2b/executor-worker.mjs",
  "compatibility_date": "2026-11-01",
  "workers_dev": false,
  "preview_urls": false
}
JSON
cat > caller.json <<'JSON'
{
  "name": "fundicao-crm-caller-local",
  "main": "private-caller.mjs",
  "compatibility_date": "2026-11-01",
  "services": [
    { "binding": "PRIVATE_LOOKUP", "service": "fundicao-crm-lookup-local", "entrypoint": "CrmLookup" },
    { "binding": "PRIVATE_HTTP", "service": "fundicao-crm-lookup-local" },
    { "binding": "EXECUTOR", "service": "fundicao-crm-executor-local", "entrypoint": "CrmExecutor" },
    { "binding": "EXECUTOR_HTTP", "service": "fundicao-crm-executor-local" }
  ]
}
JSON
"${wrangler[@]}" d1 execute B2B_DB --local --persist-to "$scratch/state" \
  --command "INSERT INTO b2b_attributions(reference_code,gclid,landing_page,cta_source) VALUES ('B2B-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','SYNTHETIC_F4_RPC','/revendedores/','hero');" >/dev/null
rpc_port="$((${B2B_TEST_PORT:-8788} + 1))"
rpc="http://127.0.0.1:$rpc_port"
setsid "${wrangler[@]}" dev -c caller.json -c lookup.json -c executor.json --ip 127.0.0.1 --port "$rpc_port" \
  --persist-to "$scratch/state" > "$scratch/rpc.log" 2>&1 &
rpc_pid=$!
for ((attempt=1; attempt<=30; attempt++)); do
  if curl --noproxy '*' -fsS "$rpc/" > "$scratch/rpc.json" 2>/dev/null; then break; fi
  if ! kill -0 "$rpc_pid" 2>/dev/null || ((attempt == 30)); then
    cat "$scratch/rpc.log"
    exit 1
  fi
  sleep 1
done
test "$(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' "$rpc/http")" = 404
python3 - "$scratch/rpc.json" <<'PYRPC'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as output:
    assert json.load(output) == {"gclid": "SYNTHETIC_F4_RPC"}
print("Wrangler local: service binding RPC com D1 funciona; fetch do Worker privado retorna 404")
PYRPC

test "$(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' "$rpc/executor-http")" = 404
test "$(curl --noproxy '*' -fsS "$rpc/executor")" = '{"state":"disabled"}'
printf '%s\n' "Wrangler local: executor privado retorna HTTP 404 e RPC desativado por padrão"
