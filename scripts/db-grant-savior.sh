#!/bin/sh
# Beri role bot (POSTGRES_USER, default wa_admin) izin BACA SAJA ke kolom tabel aplikasi SaViOr yang
# dipakai integrasi SPK (bot.projek_savior dan bot_api.spk_knowledge di db/001-schema.sql):
#   public.invoices         id, invoice_no, whatsapp                    (mencocokkan nomor WhatsApp)
#   public.production_orders id, invoice_id, product_type, quantity, division, progress, status,
#                            deadline, updated_at                          (progress + deadline projek)
#   public.production_spk   id, invoice_id, production_order_id, data, updated_at  (isi SPK)
# Kolom lain (harga, alamat, pembayaran, karyawan, ...) tetap tidak bisa dibaca bot.
#
#   make db-grant-savior
#
# Dijalankan sebagai superuser SaViOr (pemilik tabel). Aman diulang. Tabel yang belum dibuat aplikasi
# SaViOr (mis. production_spk sebelum ada invoice dirilis) dilewati: jalankan lagi setelah tabelnya ada.
set -eu

cd "$(dirname "$0")/.."
DST_CONTAINER="${DST_CONTAINER:-savior-postgres}"
DST_DB="${DST_DB:-savior}"
DST_SUPERUSER="${DST_SUPERUSER:-savior}"
BOT_USER="$(grep -E '^POSTGRES_USER=' .env 2>/dev/null | cut -d= -f2- || true)"; BOT_USER="${BOT_USER:-wa_admin}"
PSQL="${PSQL:-docker exec -i $DST_CONTAINER psql -U $DST_SUPERUSER -d $DST_DB -v ON_ERROR_STOP=1 -q}"

$PSQL <<SQL
GRANT USAGE ON SCHEMA public TO "$BOT_USER";
DO \$\$
DECLARE
  g record;
BEGIN
  FOR g IN SELECT * FROM (VALUES
    ('invoices', 'id, invoice_no, whatsapp'),
    ('production_orders', 'id, invoice_id, product_type, quantity, division, progress, status, deadline, updated_at'),
    ('production_spk', 'id, invoice_id, production_order_id, data, updated_at')
  ) AS t(tabel, kolom) LOOP
    IF to_regclass('public.' || g.tabel) IS NULL THEN
      RAISE NOTICE 'lewati public.%: tabel belum ada', g.tabel;
      CONTINUE;
    END IF;
    BEGIN
      EXECUTE format('GRANT SELECT (%s) ON public.%I TO %I', g.kolom, g.tabel, '$BOT_USER');
      RAISE NOTICE 'izin baca public.% (%) -> $BOT_USER', g.tabel, g.kolom;
    EXCEPTION WHEN undefined_column THEN
      RAISE NOTICE 'lewati public.%: kolom belum lengkap (%), jalankan lagi setelah aplikasi SaViOr memperbarui skemanya', g.tabel, SQLERRM;
    END;
  END LOOP;
END
\$\$;
SQL
echo "Izin baca SaViOr untuk $BOT_USER selesai."
