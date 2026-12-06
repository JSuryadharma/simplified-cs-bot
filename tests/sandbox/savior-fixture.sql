-- Tabel aplikasi SaViOr versi minimal (hanya kolom yang dibaca integrasi SPK) untuk database bot uji.
-- Diisi per skenario oleh tests/scenarios/run.mjs (seed_savior); data uji, bukan data pelanggan.
CREATE TABLE IF NOT EXISTS public.invoices (
  id BIGSERIAL PRIMARY KEY,
  invoice_no TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS public.production_orders (
  id BIGSERIAL PRIMARY KEY,
  invoice_id BIGINT REFERENCES public.invoices(id) ON DELETE CASCADE,
  customer_name TEXT NOT NULL DEFAULT '',
  product_type TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  division TEXT NOT NULL DEFAULT 'Potong',
  progress INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'waiting',
  deadline TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.production_spk (
  id BIGSERIAL PRIMARY KEY,
  invoice_id BIGINT NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  production_order_id BIGINT REFERENCES public.production_orders(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  data JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
