#!/usr/bin/env bash
# Siapkan instance n8n sandbox (port 5679) untuk tests/scenarios/run.mjs.
#   bash tests/sandbox/setup.sh [workflow.json]   # data n8n baru + workflow sandbox, jalankan
#   bash tests/sandbox/setup.sh down              # hentikan dan hapus data sandbox
# Workflow sumber default: workflows/wa-admin-lengkap.json (file di repo, bukan workflow live).
set -euo pipefail
cd "$(dirname "$0")/../.."

COMPOSE=(docker compose --env-file .env -f compose.yaml -f tests/sandbox/compose.test.yaml)
DATA=tests/sandbox/n8n_data

if [[ "${1:-}" == "down" ]]; then
  "${COMPOSE[@]}" rm -sfv n8n-test db-api-test db-test
  rm -rf "$DATA"
  exit 0
fi

"${COMPOSE[@]}" rm -sfv n8n-test db-api-test db-test >/dev/null 2>&1 || true
rm -rf "$DATA"
mkdir -p "$DATA"
# Hanya aset gambar knowledge yang disalin (tanpa database/credential n8n live)
rsync -a n8n_data/storage "$DATA/"

node tests/sandbox/build-test-workflow.mjs "${1:-workflows/wa-admin-lengkap.json}"
cp tests/sandbox/wa-admin-sandbox.json "$DATA/wa-admin-sandbox.json"
WF_ID=$(node -e 'const w=require(process.argv[1]);console.log((Array.isArray(w)?w[0]:w).id)' "$PWD/tests/sandbox/wa-admin-sandbox.json")

# Database bot uji yang terpisah (bukan database SaViOr)
"${COMPOSE[@]}" up -d --wait db-test db-api-test
"${COMPOSE[@]}" up -d --no-deps --wait n8n-test
"${COMPOSE[@]}" exec -T n8n-test n8n import:workflow --input=/home/node/.n8n/wa-admin-sandbox.json
"${COMPOSE[@]}" exec -T n8n-test n8n publish:workflow --id="$WF_ID"
"${COMPOSE[@]}" restart n8n-test
"${COMPOSE[@]}" up -d --no-deps --wait n8n-test
for _ in $(seq 1 60); do
  [[ "$(curl -s -o /dev/null -w "%{http_code}" -X POST -H 'content-type: application/json' -d '{}' "http://localhost:5679/webhook/whatsapp")" != "404" ]] && break
  sleep 2
done
echo "sandbox n8n siap di http://localhost:5679 (workflow $WF_ID)"
