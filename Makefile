.PHONY: validate config up down restart ps logs import import-followup import-spk sync-spk backup-workflow export-workflow doctor db-migrate db-init db-grant-savior backup fix-perms

COMPOSE = docker compose --env-file .env
# ID workflow di n8n (server: simplified-cs). Override: make export-workflow WORKFLOW_ID=...
WORKFLOW_ID ?= simplified-cs
WORKFLOW_FILE = workflows/wa-admin-lengkap.json

validate:
	docker compose --env-file .env.example config --quiet

config:
	$(COMPOSE) config --quiet

# Build + jalankan seluruh stack, tunggu sampai semua service healthy
# n8n_data dibuat lebih dulu oleh user ini; kalau dibuat Docker, folder itu milik root dan n8n gagal (EACCES)
up:
	mkdir -p n8n_data/storage
	$(COMPOSE) up -d --build --wait

# Perbaiki pemilik n8n_data untuk user node (uid 1000) di container n8n, tanpa sudo
fix-perms:
	mkdir -p n8n_data/storage
	docker run --rm -v "$(CURDIR)/n8n_data:/data" node:22-alpine chown -R 1000:1000 /data

down:
	$(COMPOSE) down

restart:
	$(COMPOSE) restart

ps:
	$(COMPOSE) ps

logs:
	$(COMPOSE) logs -f --tail=100

# Backup semua workflow yang ada di n8n (termasuk edit dari UI) ke backups/workflows_<waktu>/,
# satu file JSON per workflow. Hanya membaca n8n; backups/ tidak ikut ke git.
# Pulihkan: docker compose cp <file> n8n:/tmp/restore.json && docker compose exec n8n n8n import:workflow --input=/tmp/restore.json
backup-workflow:
	mkdir -p backups
	@ts=$$(date +%Y%m%d_%H%M%S); \
	$(COMPOSE) exec -T n8n n8n export:workflow --backup --output=/tmp/wf-backup-$$ts/ && \
	$(COMPOSE) cp n8n:/tmp/wf-backup-$$ts backups/workflows_$$ts && \
	ls -l backups/workflows_$$ts && echo "Backup workflow: backups/workflows_$$ts"

# Impor + publish ulang semua workflow ke n8n (workflow utama + follow up order + sinkron SPK), lalu restart
# sekali agar aktif. Selalu backup workflow yang sedang jalan dulu (backup-workflow); impor batal
# kalau backup gagal. Edit lewat UI n8n ikut tertimpa: ekspor dulu (make export-workflow) bila perlu.
FOLLOWUP_FILE = workflows/follow-up-order.json
FOLLOWUP_ID = follow-up-order
SPK_FILE = workflows/sinkron-spk-knowledge.json
SPK_ID = sinkron-spk-knowledge
import: backup-workflow
	$(COMPOSE) exec n8n n8n import:workflow --input=/$(WORKFLOW_FILE)
	$(COMPOSE) exec n8n n8n import:workflow --input=/$(FOLLOWUP_FILE)
	$(COMPOSE) exec n8n n8n import:workflow --input=/$(SPK_FILE)
	$(COMPOSE) exec n8n n8n publish:workflow --id=$(WORKFLOW_ID)
	$(COMPOSE) exec n8n n8n publish:workflow --id=$(FOLLOWUP_ID)
	$(COMPOSE) exec n8n n8n publish:workflow --id=$(SPK_ID)
	$(COMPOSE) restart n8n

# Hanya workflow sinkron harian SPK SaViOr -> knowledge (workflow lain tidak disentuh).
import-spk: backup-workflow
	$(COMPOSE) exec n8n n8n import:workflow --input=/$(SPK_FILE)
	$(COMPOSE) exec n8n n8n publish:workflow --id=$(SPK_ID)
	$(COMPOSE) restart n8n

# Jalankan sinkron SPK -> knowledge sekarang (tanpa menunggu jadwal 01.00).
# `n8n execute` menyalakan proses n8n kedua di container yang sama, jadi port Task Broker-nya
# dipindah agar tidak bentrok dengan n8n yang sedang jalan (5679).
sync-spk:
	$(COMPOSE) exec -e N8N_RUNNERS_BROKER_PORT=5689 n8n n8n execute --id=$(SPK_ID)

# Hanya workflow kirim follow up order (workflow utama tidak disentuh).
import-followup: backup-workflow
	$(COMPOSE) exec n8n n8n import:workflow --input=/$(FOLLOWUP_FILE)
	$(COMPOSE) exec n8n n8n publish:workflow --id=$(FOLLOWUP_ID)
	$(COMPOSE) restart n8n

# Ekspor workflow terbaru dari n8n ke workflows/wa-admin-lengkap.json (untuk di-commit).
# Verify token Meta di node "Cek Verify Token Meta" diganti placeholder agar tidak ikut ke repo publik.
export-workflow:
	$(COMPOSE) exec -T n8n n8n export:workflow --id=$(WORKFLOW_ID) --output=/tmp/workflow-export.json
	$(COMPOSE) cp n8n:/tmp/workflow-export.json $(WORKFLOW_FILE).tmp
	sed -E "s/(WHATSAPP_VERIFY_TOKEN \|\| ')[^']*'/\1GANTI_VERIFY_TOKEN_META'/" $(WORKFLOW_FILE).tmp > $(WORKFLOW_FILE)
	rm -f $(WORKFLOW_FILE).tmp
	@echo "Diekspor ke $(WORKFLOW_FILE). Cek 'git diff' sebelum commit."

doctor:
	node scripts/doctor.mjs

# Database bot ada di Postgres milik SaViOr (container savior-postgres, ../GitHub/savior-app)
SAVIOR_PG = docker exec -i savior-postgres psql -U savior -d savior -v ON_ERROR_STOP=1

# Sekali untuk database SaViOr baru: buat role n8n_bot (+ POSTGRES_USER bila belum ada) + skema bot dari db/*.sql
db-init:
	sh scripts/db-init.sh

# Izin BACA SAJA ke kolom tabel SaViOr yang dipakai integrasi SPK (invoices, production_orders,
# production_spk). Sekali per database; ulangi bila tabel SaViOr baru dibuat setelahnya.
db-grant-savior:
	sh scripts/db-grant-savior.sh

# Terapkan satu file SQL bot ke database yang sudah ada: make db-migrate FILE=db/00x-....sql
db-migrate:
	u=$$(grep -E '^POSTGRES_USER=' .env | cut -d= -f2-); { echo "SET ROLE $${u:-wa_admin};"; cat $(FILE); } | $(SAVIOR_PG)
	$(COMPOSE) restart db-api

# Backup database SaViOr (termasuk skema bot), snapshot Qdrant, dan n8n_data ke backups/stack_<waktu>/
backup:
	sh scripts/backup-stack.sh
