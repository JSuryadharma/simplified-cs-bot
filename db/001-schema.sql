-- Skema bot Simplified CS Bot: bot.tickets, bot.orders, bot.order_leads (percakapan yang
-- menggantung: order belum lanjut atau pertanyaan belum dijawab, untuk follow up), dan
-- bot.sent_media (gambar yang dikirim admin, untuk mengenali gambar yang di-reply pelanggan).
-- Pelanggan dikenali dari nomor WhatsApp (customer_phone) yang disimpan langsung di
-- kedua tabel. Riwayat chat, gaya owner, dan knowledge tidak disimpan di sini:
-- knowledge ada di Qdrant, keputusan balas/eskalasi dibuat model AI di workflow.
-- Aman dijalankan ulang (IF NOT EXISTS / CREATE OR REPLACE).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS bot;
CREATE SCHEMA IF NOT EXISTS bot_api;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'n8n_bot') THEN
    CREATE ROLE n8n_bot NOLOGIN;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION bot.normalize_phone(p_phone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g')
$$;

CREATE TABLE IF NOT EXISTS bot.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL UNIQUE,
  customer_phone text NOT NULL,
  customer_name text,
  status text NOT NULL DEFAULT 'baru',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(16,2) NOT NULL DEFAULT 0,
  shipping_cost numeric(16,2) NOT NULL DEFAULT 0,
  total numeric(16,2) GENERATED ALWAYS AS (subtotal + shipping_cost) STORED,
  shipping_address text,
  tracking_number text,
  notes text,
  ordered_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_phone_updated_idx ON bot.orders (customer_phone, updated_at DESC);

CREATE TABLE IF NOT EXISTS bot.tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT ('TKT-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
  customer_phone text NOT NULL,
  customer_name text,
  status text NOT NULL DEFAULT 'waiting_owner'
    CHECK (status IN ('waiting_owner', 'owner_replied', 'resolved', 'cancelled')),
  customer_question text NOT NULL,
  needs_summary text,
  owner_question text,
  owner_answer text,
  owner_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  owner_replied_at timestamptz,
  resolved_at timestamptz
);
-- Satu tiket aktif per pelanggan; pertanyaan baru digabung ke tiket yang sama
CREATE UNIQUE INDEX IF NOT EXISTS tickets_one_active_per_customer
  ON bot.tickets (customer_phone) WHERE status IN ('waiting_owner', 'owner_replied');

-- Pengaturan yang bisa diubah dari dashboard (menu Pengaturan). Satu baris per kelompok,
-- mis. key 'followup'. Nilai yang kosong memakai default dari .env.
CREATE TABLE IF NOT EXISTS bot.settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Pelanggan yang menyatakan mau order (lead). Dipakai untuk mendeteksi chat order yang belum
-- di-follow up (dashboard tab "Follow up") dan oleh workflow cron follow-up-order.
-- Satu lead aktif (open / followed_up) per pelanggan. Lead dianggap "converted" otomatis bila
-- ada bot.orders untuk nomor itu setelah first_intent_at.
CREATE TABLE IF NOT EXISTS bot.order_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_phone text NOT NULL,
  customer_name text,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'followed_up', 'converted', 'closed')),
  intent_text text,                 -- pesan pelanggan pertama yang menunjukkan niat order
  konteks_order text,               -- detail order yang sudah diketahui (dari AI), mis. "produk: kaos; model: V-neck"
  last_customer_text text,
  last_customer_at timestamptz,
  last_bot_text text,
  last_bot_at timestamptz,
  followup_count integer NOT NULL DEFAULT 0,
  followup_attempted_at timestamptz, -- percobaan follow up terakhir (berhasil atau gagal)
  followed_up_at timestamptz,        -- follow up terakhir yang terkirim
  last_followup_text text,           -- pesan follow up (juga draf bila gagal kirim)
  last_error text,
  owner_note text,
  first_intent_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Yang menggantung: 'order' (niat order belum lanjut) atau 'pertanyaan' (admin bertanya, pelanggan diam)
ALTER TABLE bot.order_leads ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT 'order'
  CHECK (reason IN ('order', 'pertanyaan'));
CREATE UNIQUE INDEX IF NOT EXISTS order_leads_one_active_per_customer
  ON bot.order_leads (customer_phone) WHERE status IN ('open', 'followed_up');
CREATE INDEX IF NOT EXISTS order_leads_status_idx ON bot.order_leads (status, updated_at DESC);

-- Gambar yang dikirim admin ke pelanggan (aset knowledge dari bot, atau gambar balasan owner).
-- Bukan riwayat chat: hanya id pesan WhatsApp + aset/caption, supaya saat pelanggan me-reply (quote)
-- gambar itu atau bilang "samain kaya gini", bot tahu gambar mana yang dimaksud sebagai referensi desain.
CREATE TABLE IF NOT EXISTS bot.sent_media (
  wa_message_id text PRIMARY KEY,   -- id pesan WhatsApp (wamid) dari respons kirim gambar
  customer_phone text NOT NULL,
  sender text NOT NULL DEFAULT 'bot' CHECK (sender IN ('bot', 'owner')),
  asset_id text,
  asset_path text,
  caption text,
  description text,
  produk text,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sent_media_phone_idx ON bot.sent_media (customer_phone, sent_at DESC);

-- ---------------------------------------------------------------------------
-- API untuk PostgREST (role n8n_bot)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bot_api.health()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = bot, public
AS $$
  SELECT jsonb_build_object('status', 'ok', 'service', 'simplified-cs-bot-db', 'time', now())
$$;

CREATE OR REPLACE FUNCTION bot.order_json(o bot.orders)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'order_id', o.id,
    'order_number', o.order_number,
    'customer_phone', o.customer_phone,
    'customer_name', coalesce(o.customer_name, 'Pelanggan'),
    'status', o.status,
    'items', o.items,
    'subtotal', o.subtotal,
    'shipping_cost', o.shipping_cost,
    'total', o.total,
    'shipping_address', o.shipping_address,
    'tracking_number', o.tracking_number,
    'notes', o.notes,
    'ordered_at', o.ordered_at,
    'updated_at', o.updated_at
  )
$$;

-- Pesan pelanggan masuk: kembalikan konteks untuk model AI (order + tiket terbuka).
CREATE OR REPLACE FUNCTION bot_api.receive_customer(
  p_message_id text,
  p_phone text,
  p_name text,
  p_text text,
  p_timestamp timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_phone text := bot.normalize_phone(p_phone);
  v_ticket bot.tickets%ROWTYPE;
  v_orders jsonb;
  v_lead bot.order_leads%ROWTYPE;
  v_recent jsonb := '[]'::jsonb;
BEGIN
  IF v_phone = '' OR coalesce(trim(p_text), '') = '' THEN
    RETURN jsonb_build_object('action', 'ignore', 'reason', 'empty_phone_or_text');
  END IF;

  SELECT * INTO v_ticket FROM bot.tickets
  WHERE customer_phone = v_phone AND status IN ('waiting_owner', 'owner_replied')
  ORDER BY created_at DESC LIMIT 1;

  SELECT coalesce(jsonb_agg(bot.order_json(o) ORDER BY o.updated_at DESC), '[]'::jsonb) INTO v_orders
  FROM (SELECT * FROM bot.orders WHERE customer_phone = v_phone ORDER BY updated_at DESC LIMIT 20) o;

  -- Riwayat chat tidak disimpan. Konteks singkat diambil dari lead aktif (bot.order_leads):
  -- chat terakhir pelanggan + balasan terakhir admin (atau pesan follow up) dan konteks order,
  -- supaya pelanggan yang menjawab pertanyaan admin dengan mengetik (bukan tombol) tetap nyambung.
  SELECT * INTO v_lead FROM bot.order_leads
  WHERE customer_phone = v_phone AND status IN ('open', 'followed_up')
    AND CASE WHEN status = 'followed_up' AND last_followup_text IS NOT NULL
             THEN followed_up_at > now() - interval '14 days'
             ELSE greatest(last_bot_at, last_customer_at) > now() - interval '3 days' END
  ORDER BY updated_at DESC LIMIT 1;
  IF v_lead.id IS NOT NULL THEN
    IF v_lead.last_customer_text IS NOT NULL THEN
      v_recent := v_recent || jsonb_build_array(jsonb_build_object(
        'sender', 'customer', 'text', v_lead.last_customer_text, 'time', v_lead.last_customer_at));
    END IF;
    IF v_lead.status = 'followed_up' AND v_lead.last_followup_text IS NOT NULL THEN
      v_recent := v_recent || jsonb_build_array(jsonb_build_object(
        'sender', 'bot', 'type', 'follow_up_order', 'text', v_lead.last_followup_text,
        'time', v_lead.followed_up_at, 'konteks_order', v_lead.konteks_order));
    ELSIF v_lead.last_bot_text IS NOT NULL THEN
      v_recent := v_recent || jsonb_build_array(jsonb_build_object(
        'sender', 'bot', 'type', 'balasan_terakhir', 'text', v_lead.last_bot_text,
        'time', v_lead.last_bot_at, 'konteks_order', v_lead.konteks_order));
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'action', 'classify',
    'customer_id', v_phone,
    'customer_phone', v_phone,
    'customer_name', coalesce(nullif(trim(p_name), ''), 'Pelanggan'),
    'message_id', p_message_id,
    'message_text', trim(p_text),
    'recent_messages', v_recent,
    'orders', v_orders,
    -- Projek produksi pelanggan ini di aplikasi SaViOr (SPK + progress), dicocokkan dari nomor WhatsApp
    -- invoice. Kosong bila belum ada / izin baca tabel SaViOr belum diberikan (make db-grant-savior).
    'projek_savior', bot.projek_savior(v_phone),
    'open_ticket_id', v_ticket.id,
    'open_ticket_code', v_ticket.code,
    'open_ticket_question', v_ticket.customer_question,
    'open_ticket_owner_question', v_ticket.owner_question
  );
END
$$;

-- Model AI memutuskan ESCALATE: buka tiket, atau tambahkan pertanyaan ke tiket aktif.
CREATE OR REPLACE FUNCTION bot_api.open_ticket(
  p_phone text,
  p_name text,
  p_question text,
  p_summary text DEFAULT NULL,
  p_owner_question text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_phone text := bot.normalize_phone(p_phone);
  v_question text := coalesce(nullif(trim(p_question), ''), nullif(trim(p_summary), ''), 'Pertanyaan pelanggan');
  v_ticket bot.tickets%ROWTYPE;
  v_previous text;
BEGIN
  SELECT * INTO v_ticket FROM bot.tickets
  WHERE customer_phone = v_phone AND status IN ('waiting_owner', 'owner_replied')
  ORDER BY created_at DESC LIMIT 1 FOR UPDATE;

  IF v_ticket.id IS NOT NULL THEN
    v_previous := v_ticket.customer_question;
    UPDATE bot.tickets
    SET customer_question = concat_ws(E'\n', customer_question, v_question),
        needs_summary = concat_ws(E'\n', needs_summary, nullif(trim(p_summary), '')),
        owner_question = concat_ws(E'\n', owner_question, nullif(trim(p_owner_question), '')),
        customer_name = coalesce(nullif(trim(p_name), ''), customer_name)
    WHERE id = v_ticket.id
    RETURNING * INTO v_ticket;
  ELSE
    INSERT INTO bot.tickets(customer_phone, customer_name, customer_question, needs_summary, owner_question)
    VALUES (v_phone, nullif(trim(p_name), ''), v_question, nullif(trim(p_summary), ''), nullif(trim(p_owner_question), ''))
    RETURNING * INTO v_ticket;
  END IF;

  RETURN jsonb_build_object(
    'ticket_id', v_ticket.id,
    'ticket_code', v_ticket.code,
    'customer_phone', v_ticket.customer_phone,
    'customer_name', coalesce(v_ticket.customer_name, 'Pelanggan'),
    'new_question', v_question,
    'previous_question', v_previous
  );
END
$$;

CREATE OR REPLACE FUNCTION bot.owner_orders(p_filter text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = bot, public
AS $$
  WITH picked AS (
    SELECT o.* FROM bot.orders o
    WHERE CASE
      WHEN p_filter = 'hari ini' THEN o.ordered_at >= date_trunc('day', now())
      WHEN p_filter = 'semua' THEN true
      ELSE o.customer_phone = p_filter
    END
    ORDER BY o.ordered_at DESC
    LIMIT 100
  )
  SELECT jsonb_build_object(
    'action', 'summarize_orders',
    'filter', p_filter,
    'order_count', (SELECT count(*) FROM picked),
    'grand_total', (SELECT coalesce(sum(total), 0) FROM picked),
    'orders', (SELECT coalesce(jsonb_agg(bot.order_json(p) ORDER BY p.ordered_at DESC), '[]'::jsonb) FROM picked p)
  )
$$;

-- Pesan dari owner: /pesanan ..., #TKT-XXXXXXXX jawaban, atau bantuan.
CREATE OR REPLACE FUNCTION bot_api.receive_owner(
  p_message_id text,
  p_phone text,
  p_text text,
  p_timestamp timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $_$
DECLARE
  v_text text := trim(coalesce(p_text, ''));
  v_arg text;
  v_match text[];
  v_ticket bot.tickets%ROWTYPE;
BEGIN
  IF v_text ~* '^/pesanan([[:space:]]|$)' THEN
    v_arg := trim(regexp_replace(v_text, '^/pesanan[[:space:]]*', '', 'i'));
    IF v_arg = '' OR lower(v_arg) IN ('hari_ini', 'hari ini') THEN
      v_arg := 'hari ini';
    ELSIF lower(v_arg) = 'semua' THEN
      v_arg := 'semua';
    ELSE
      v_arg := bot.normalize_phone(v_arg);
    END IF;
    RETURN bot.owner_orders(v_arg);
  END IF;

  v_match := regexp_match(v_text, '^#?(TKT-[A-Za-z0-9]{8})[[:space:]]+(.+)$', 'i');
  IF v_match IS NOT NULL THEN
    SELECT * INTO v_ticket FROM bot.tickets
    WHERE upper(code) = upper(v_match[1]) AND status IN ('waiting_owner', 'owner_replied')
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE;

    IF v_ticket.id IS NULL THEN
      RETURN jsonb_build_object(
        'action', 'help',
        'text', 'Tiket tidak ditemukan atau sudah selesai. Cek kode tiket lalu kirim: #TKT-XXXXXXXX jawaban'
      );
    END IF;

    UPDATE bot.tickets
    SET status = 'owner_replied', owner_answer = trim(v_match[2]),
        owner_message_id = p_message_id, owner_replied_at = p_timestamp
    WHERE id = v_ticket.id
    RETURNING * INTO v_ticket;

    RETURN jsonb_build_object(
      'action', 'forward_customer',
      'ticket_id', v_ticket.id,
      'ticket_code', v_ticket.code,
      'customer_phone', v_ticket.customer_phone,
      'customer_question', v_ticket.customer_question,
      'owner_answer', v_ticket.owner_answer
    );
  END IF;

  RETURN jsonb_build_object(
    'action', 'help',
    'text', concat(
      'Perintah admin:', E'\n',
      '/pesanan — ringkasan order hari ini', E'\n',
      '/pesanan 628xxx — order pelanggan tertentu', E'\n',
      '/pesanan semua — maksimal 100 order terbaru', E'\n',
      '#TKT-XXXXXXXX jawaban — teruskan jawaban ke pelanggan'
    )
  );
END
$_$;

-- Jawaban owner sudah terkirim ke pelanggan: tutup tiket.
CREATE OR REPLACE FUNCTION bot_api.complete_owner_reply(p_ticket_id uuid, p_provider_message_id text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_ticket bot.tickets%ROWTYPE;
BEGIN
  UPDATE bot.tickets
  SET status = 'resolved', resolved_at = coalesce(resolved_at, now())
  WHERE id = p_ticket_id
  RETURNING * INTO v_ticket;

  IF v_ticket.id IS NULL THEN
    RAISE EXCEPTION 'ticket_not_found';
  END IF;

  RETURN jsonb_build_object(
    'ticket_id', v_ticket.id,
    'ticket_code', v_ticket.code,
    'customer_phone', v_ticket.customer_phone,
    'question', v_ticket.customer_question,
    'answer', coalesce(v_ticket.owner_answer, ''),
    'source', 'owner_escalation'
  );
END
$$;

CREATE OR REPLACE FUNCTION bot_api.upsert_order(
  p_order_number text,
  p_customer_phone text,
  p_customer_name text,
  p_status text,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_subtotal numeric DEFAULT 0,
  p_shipping_cost numeric DEFAULT 0,
  p_shipping_address text DEFAULT NULL,
  p_tracking_number text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_ordered_at timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_phone text := bot.normalize_phone(p_customer_phone);
  v_order bot.orders%ROWTYPE;
BEGIN
  IF trim(coalesce(p_order_number, '')) = '' OR v_phone = '' THEN
    RAISE EXCEPTION 'order_number_and_customer_phone_required';
  END IF;

  INSERT INTO bot.orders(order_number, customer_phone, customer_name, status, items, subtotal, shipping_cost,
                         shipping_address, tracking_number, notes, ordered_at, updated_at)
  VALUES (trim(p_order_number), v_phone, nullif(trim(p_customer_name), ''), coalesce(nullif(trim(p_status), ''), 'baru'),
          coalesce(p_items, '[]'::jsonb), coalesce(p_subtotal, 0), coalesce(p_shipping_cost, 0),
          p_shipping_address, p_tracking_number, p_notes, coalesce(p_ordered_at, now()), now())
  ON CONFLICT (order_number) DO UPDATE SET
    customer_phone = EXCLUDED.customer_phone,
    customer_name = coalesce(EXCLUDED.customer_name, bot.orders.customer_name),
    status = EXCLUDED.status,
    items = EXCLUDED.items,
    subtotal = EXCLUDED.subtotal,
    shipping_cost = EXCLUDED.shipping_cost,
    shipping_address = EXCLUDED.shipping_address,
    tracking_number = EXCLUDED.tracking_number,
    notes = EXCLUDED.notes,
    ordered_at = EXCLUDED.ordered_at,
    updated_at = now()
  RETURNING * INTO v_order;

  RETURN jsonb_build_object(
    'saved', true,
    'order_number', v_order.order_number,
    'customer_phone', v_order.customer_phone,
    'status', v_order.status,
    'total', v_order.total,
    'updated_at', v_order.updated_at
  );
END
$$;

-- ---------------------------------------------------------------------------
-- Dashboard tiket & order (port 4000)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION bot_api.dashboard_tickets()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = bot, public
AS $$
  SELECT coalesce(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb)
  FROM (
    SELECT t.created_at, jsonb_build_object(
      'ticket_id', t.id,
      'code', t.code,
      'status', t.status,
      'customer_id', t.customer_phone,
      'customer_name', coalesce(t.customer_name, 'Pelanggan'),
      'customer_phone', t.customer_phone,
      'question', t.customer_question,
      'needs_summary', t.needs_summary,
      'owner_question', t.owner_question,
      'owner_answer', t.owner_answer,
      'created_at', t.created_at,
      'owner_replied_at', t.owner_replied_at,
      'resolved_at', t.resolved_at
    ) AS item
    FROM bot.tickets t
    ORDER BY t.created_at DESC
    LIMIT 200
  ) x
$$;

CREATE OR REPLACE FUNCTION bot_api.dashboard_update_ticket_summary(p_ticket_id uuid, p_summary text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_summary text := nullif(trim(coalesce(p_summary, '')), '');
BEGIN
  UPDATE bot.tickets SET needs_summary = v_summary WHERE id = p_ticket_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ticket_not_found';
  END IF;
  RETURN jsonb_build_object('updated', true, 'ticket_id', p_ticket_id, 'needs_summary', v_summary);
END
$$;

-- Tombol "Selesaikan" di dashboard: tutup tiket terbuka tanpa mengirim chat ke pelanggan.
-- Setelah ditutup, pesan pelanggan berikutnya kembali dijawab bot seperti biasa.
CREATE OR REPLACE FUNCTION bot_api.dashboard_close_ticket(p_ticket_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_ticket bot.tickets%ROWTYPE;
BEGIN
  UPDATE bot.tickets
  SET status = 'resolved', resolved_at = now()
  WHERE id = p_ticket_id AND status IN ('waiting_owner', 'owner_replied')
  RETURNING * INTO v_ticket;
  IF v_ticket.id IS NULL THEN
    IF EXISTS (SELECT 1 FROM bot.tickets WHERE id = p_ticket_id) THEN
      RETURN jsonb_build_object('closed', false, 'reason', 'already_closed', 'ticket_id', p_ticket_id);
    END IF;
    RAISE EXCEPTION 'ticket_not_found';
  END IF;
  RETURN jsonb_build_object('closed', true, 'ticket_id', v_ticket.id, 'ticket_code', v_ticket.code, 'resolved_at', v_ticket.resolved_at);
END
$$;

CREATE OR REPLACE FUNCTION bot_api.dashboard_orders_range(p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = bot, public
AS $$
  SELECT coalesce(jsonb_agg(bot.order_json(o) ORDER BY o.ordered_at DESC), '[]'::jsonb)
  FROM bot.orders o
  WHERE o.ordered_at >= p_from AND o.ordered_at < p_to
$$;

-- "confirmed" = order yang statusnya sudah lewat dari 'baru'
CREATE OR REPLACE FUNCTION bot_api.dashboard_month_orders(p_month date)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = bot, public
AS $$
  WITH day_stats AS (
    SELECT d.day,
           count(o.id) AS order_count,
           coalesce(sum(o.total), 0) AS total_value,
           count(o.id) FILTER (WHERE o.status <> 'baru') AS confirmed_count
    FROM generate_series(
      date_trunc('month', p_month)::date,
      (date_trunc('month', p_month) + interval '1 month - 1 day')::date,
      interval '1 day'
    ) AS d(day)
    LEFT JOIN bot.orders o ON o.ordered_at::date = d.day::date
    GROUP BY d.day
  )
  SELECT jsonb_build_object(
    'month', p_month,
    'total_orders', coalesce(sum(order_count), 0),
    'total_value', coalesce(sum(total_value), 0),
    'confirmed_orders', coalesce(sum(confirmed_count), 0),
    'days', coalesce(jsonb_agg(jsonb_build_object(
      'date', day::date, 'orders', order_count, 'confirmed', confirmed_count, 'value', total_value
    ) ORDER BY day), '[]'::jsonb)
  )
  FROM day_stats
$$;

-- ---------------------------------------------------------------------------
-- Lead order & follow up
-- ---------------------------------------------------------------------------

-- Aktivitas terakhir sebuah lead: chat pelanggan/bot, percobaan follow up, atau balasan owner di tiket.
CREATE OR REPLACE FUNCTION bot.lead_last_activity(l bot.order_leads)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = bot, public
AS $$
  SELECT greatest(l.first_intent_at, l.last_customer_at, l.last_bot_at, l.followup_attempted_at,
    (SELECT max(greatest(t.created_at, t.owner_replied_at, t.resolved_at)) FROM bot.tickets t WHERE t.customer_phone = l.customer_phone))
$$;

CREATE OR REPLACE FUNCTION bot.lead_json(l bot.order_leads)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = bot, public
AS $$
  SELECT jsonb_build_object(
    'lead_id', l.id,
    'customer_phone', l.customer_phone,
    'customer_name', coalesce(l.customer_name, 'Pelanggan'),
    'status', l.status,
    'reason', l.reason,
    'intent_text', l.intent_text,
    'konteks_order', l.konteks_order,
    'last_customer_text', l.last_customer_text,
    'last_customer_at', l.last_customer_at,
    'last_bot_text', l.last_bot_text,
    'last_bot_at', l.last_bot_at,
    'followup_count', l.followup_count,
    'followup_attempted_at', l.followup_attempted_at,
    'followed_up_at', l.followed_up_at,
    'last_followup_text', l.last_followup_text,
    'last_error', l.last_error,
    'owner_note', l.owner_note,
    'first_intent_at', l.first_intent_at,
    'updated_at', l.updated_at,
    'last_activity_at', bot.lead_last_activity(l),
    'within_24h', coalesce(l.last_customer_at > now() - interval '24 hours', false),
    'open_ticket_code', (SELECT t.code FROM bot.tickets t WHERE t.customer_phone = l.customer_phone
                           AND t.status IN ('waiting_owner', 'owner_replied') ORDER BY t.created_at DESC LIMIT 1),
    'order_number', (SELECT o.order_number FROM bot.orders o WHERE o.customer_phone = l.customer_phone
                       AND o.ordered_at >= l.first_intent_at ORDER BY o.ordered_at DESC LIMIT 1)
  )
$$;

-- Lead yang sudah punya order setelah niat order pertama ditandai converted.
CREATE OR REPLACE FUNCTION bot.mark_converted_leads()
RETURNS integer
LANGUAGE sql
SET search_path = bot, public
AS $$
  WITH done AS (
    UPDATE bot.order_leads l SET status = 'converted', updated_at = now()
    WHERE l.status IN ('open', 'followed_up')
      AND EXISTS (SELECT 1 FROM bot.orders o WHERE o.customer_phone = l.customer_phone AND o.ordered_at >= l.first_intent_at)
    RETURNING 1
  )
  SELECT count(*)::integer FROM done
$$;

-- Dipanggil workflow utama setelah keputusan AI untuk setiap pesan pelanggan.
-- Membuat lead (percakapan yang perlu dipantau) bila pesan menunjukkan niat order (p_order_intent) atau
-- balasan bot menanyakan sesuatu ke pelanggan (p_pending). Bila sudah ada lead aktif, catat chat terbaru;
-- lead 'pertanyaan' ditutup sendiri bila pelanggan sudah menjawab dan bot tidak bertanya lagi.
DROP FUNCTION IF EXISTS bot_api.track_lead(text, text, text, boolean, text, text);
CREATE OR REPLACE FUNCTION bot_api.track_lead(
  p_phone text,
  p_name text,
  p_text text,
  p_order_intent boolean DEFAULT false,
  p_bot_reply text DEFAULT NULL,
  p_konteks text DEFAULT NULL,
  p_pending boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_phone text := bot.normalize_phone(p_phone);
  v_text text := nullif(trim(coalesce(p_text, '')), '');
  v_reply text := nullif(trim(coalesce(p_bot_reply, '')), '');
  v_konteks text := nullif(trim(coalesce(p_konteks, '')), '');
  v_order boolean := coalesce(p_order_intent, false);
  v_pending boolean := coalesce(p_pending, false);
  v_lead bot.order_leads%ROWTYPE;
  v_created boolean := false;
BEGIN
  IF v_phone = '' THEN
    RETURN jsonb_build_object('tracked', false, 'reason', 'empty_phone');
  END IF;

  SELECT * INTO v_lead FROM bot.order_leads
  WHERE customer_phone = v_phone AND status IN ('open', 'followed_up')
  ORDER BY created_at DESC LIMIT 1 FOR UPDATE;

  IF v_lead.id IS NULL THEN
    IF NOT v_order AND NOT v_pending THEN
      RETURN jsonb_build_object('tracked', false, 'reason', 'nothing_pending');
    END IF;
    INSERT INTO bot.order_leads(customer_phone, customer_name, reason, intent_text, konteks_order,
                                last_customer_text, last_customer_at, last_bot_text, last_bot_at)
    VALUES (v_phone, nullif(trim(p_name), ''), CASE WHEN v_order THEN 'order' ELSE 'pertanyaan' END,
            CASE WHEN v_order THEN v_text END, v_konteks, v_text, now(), v_reply,
            CASE WHEN v_reply IS NOT NULL THEN now() END)
    RETURNING * INTO v_lead;
    v_created := true;
  ELSIF v_lead.reason = 'pertanyaan' AND NOT v_order AND NOT v_pending THEN
    -- Pelanggan sudah menjawab dan admin tidak menunggu apa-apa lagi: tidak menggantung lagi
    UPDATE bot.order_leads SET
      status = 'closed',
      customer_name = coalesce(nullif(trim(p_name), ''), customer_name),
      last_customer_text = coalesce(v_text, last_customer_text),
      last_customer_at = now(),
      last_bot_text = coalesce(v_reply, last_bot_text),
      last_bot_at = CASE WHEN v_reply IS NOT NULL THEN now() ELSE last_bot_at END,
      owner_note = coalesce(owner_note, 'Selesai: pelanggan sudah membalas'),
      last_error = NULL,
      updated_at = now()
    WHERE id = v_lead.id
    RETURNING * INTO v_lead;
  ELSE
    -- Pelanggan membalas (juga setelah follow up): lead kembali "open" dan jam idle mulai dari nol
    UPDATE bot.order_leads SET
      status = 'open',
      reason = CASE WHEN v_order THEN 'order' ELSE reason END,
      customer_name = coalesce(nullif(trim(p_name), ''), customer_name),
      intent_text = coalesce(intent_text, CASE WHEN v_order THEN v_text END),
      konteks_order = coalesce(v_konteks, konteks_order),
      last_customer_text = coalesce(v_text, last_customer_text),
      last_customer_at = now(),
      last_bot_text = coalesce(v_reply, last_bot_text),
      last_bot_at = CASE WHEN v_reply IS NOT NULL THEN now() ELSE last_bot_at END,
      last_error = NULL,
      updated_at = now()
    WHERE id = v_lead.id
    RETURNING * INTO v_lead;
  END IF;

  RETURN jsonb_build_object('tracked', true, 'created', v_created, 'lead_id', v_lead.id, 'status', v_lead.status);
END
$$;

-- Lead yang perlu di-follow up (dashboard). Follow up hanya dikirim lewat tombol owner.
-- Syarat: aktif, belum ada order baru, tidak ada tiket yang menunggu owner, follow up < p_max,
-- dan tidak ada aktivitas selama p_days hari. p_lead_id = follow up satu lead sekarang (dari dashboard),
-- tanpa syarat jumlah hari / jumlah follow up.
CREATE OR REPLACE FUNCTION bot_api.followup_due(
  p_days numeric DEFAULT 3,
  p_max integer DEFAULT 1,
  p_lead_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 20
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM bot.mark_converted_leads();
  SELECT coalesce(jsonb_agg(bot.lead_json(l) ORDER BY bot.lead_last_activity(l)), '[]'::jsonb) INTO v_result
  FROM (
    SELECT * FROM bot.order_leads l
    WHERE l.status IN ('open', 'followed_up')
      AND CASE WHEN p_lead_id IS NOT NULL THEN l.id = p_lead_id ELSE
            l.followup_count < greatest(coalesce(p_max, 1), 0)
            AND bot.lead_last_activity(l) <= now() - make_interval(secs => greatest(coalesce(p_days, 3), 0) * 86400)
            AND NOT EXISTS (SELECT 1 FROM bot.tickets t WHERE t.customer_phone = l.customer_phone
                              AND t.status IN ('waiting_owner', 'owner_replied'))
          END
    ORDER BY bot.lead_last_activity(l)
    LIMIT greatest(coalesce(p_limit, 20), 1)
  ) l;
  RETURN v_result;
END
$$;

-- Hasil satu percobaan follow up. Gagal pun dicatat (dengan draf pesannya) supaya owner bisa
-- mengirim manual dan cron tidak mencoba lagi sebelum p_days hari berikutnya.
CREATE OR REPLACE FUNCTION bot_api.mark_followup(
  p_lead_id uuid,
  p_text text,
  p_sent boolean,
  p_error text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_lead bot.order_leads%ROWTYPE;
  v_text text := nullif(trim(coalesce(p_text, '')), '');
BEGIN
  UPDATE bot.order_leads SET
    followup_attempted_at = now(),
    last_followup_text = coalesce(v_text, last_followup_text),
    status = CASE WHEN p_sent THEN 'followed_up' ELSE status END,
    followup_count = followup_count + CASE WHEN p_sent THEN 1 ELSE 0 END,
    followed_up_at = CASE WHEN p_sent THEN now() ELSE followed_up_at END,
    last_bot_text = CASE WHEN p_sent THEN coalesce(v_text, last_bot_text) ELSE last_bot_text END,
    last_bot_at = CASE WHEN p_sent THEN now() ELSE last_bot_at END,
    last_error = CASE WHEN p_sent THEN NULL ELSE left(coalesce(nullif(trim(p_error), ''), 'gagal kirim'), 500) END,
    updated_at = now()
  WHERE id = p_lead_id
  RETURNING * INTO v_lead;
  IF v_lead.id IS NULL THEN
    RAISE EXCEPTION 'lead_not_found';
  END IF;
  RETURN jsonb_build_object('lead_id', v_lead.id, 'status', v_lead.status, 'sent', p_sent,
                            'followup_count', v_lead.followup_count, 'last_error', v_lead.last_error);
END
$$;

-- Dashboard: daftar lead. p_scope 'active' (open + followed_up) atau 'all' (200 terbaru).
CREATE OR REPLACE FUNCTION bot_api.dashboard_leads(p_scope text DEFAULT 'active')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM bot.mark_converted_leads();
  SELECT coalesce(jsonb_agg(bot.lead_json(l) ORDER BY bot.lead_last_activity(l) DESC), '[]'::jsonb) INTO v_result
  FROM (
    SELECT * FROM bot.order_leads l
    WHERE coalesce(p_scope, 'active') = 'all' OR l.status IN ('open', 'followed_up')
    ORDER BY l.updated_at DESC
    LIMIT 200
  ) l;
  RETURN v_result;
END
$$;

-- Dashboard: tindakan owner pada lead.
--   manual_followup = owner sudah menghubungi sendiri (jam idle mulai dari nol)
--   converted / closed = selesai (sudah order / tidak jadi), open = buka lagi
CREATE OR REPLACE FUNCTION bot_api.dashboard_update_lead(p_lead_id uuid, p_action text, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_lead bot.order_leads%ROWTYPE;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
BEGIN
  IF p_action NOT IN ('manual_followup', 'converted', 'closed', 'open') THEN
    RAISE EXCEPTION 'invalid_action';
  END IF;
  UPDATE bot.order_leads SET
    status = CASE p_action WHEN 'manual_followup' THEN 'followed_up' ELSE p_action END,
    followup_count = followup_count + CASE WHEN p_action = 'manual_followup' THEN 1 ELSE 0 END,
    followed_up_at = CASE WHEN p_action = 'manual_followup' THEN now() ELSE followed_up_at END,
    last_bot_at = CASE WHEN p_action = 'manual_followup' THEN now() ELSE last_bot_at END,
    last_error = CASE WHEN p_action = 'manual_followup' THEN NULL ELSE last_error END,
    owner_note = coalesce(v_note, owner_note),
    updated_at = now()
  WHERE id = p_lead_id
  RETURNING * INTO v_lead;
  IF v_lead.id IS NULL THEN
    RAISE EXCEPTION 'lead_not_found';
  END IF;
  RETURN bot.lead_json(v_lead);
END
$$;

-- Pengaturan dashboard: baca / simpan satu kelompok (nilai mentah; default .env digabung oleh pemakai).
CREATE OR REPLACE FUNCTION bot_api.get_settings(p_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = bot, public
AS $$
  SELECT coalesce((SELECT jsonb_build_object('key', s.key, 'value', s.value, 'updated_at', s.updated_at)
                   FROM bot.settings s WHERE s.key = p_key),
                  jsonb_build_object('key', p_key, 'value', '{}'::jsonb, 'updated_at', NULL))
$$;

CREATE OR REPLACE FUNCTION bot_api.dashboard_save_settings(p_key text, p_value jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
BEGIN
  IF coalesce(p_key, '') !~ '^[a-z_]{1,40}$' OR jsonb_typeof(p_value) <> 'object' THEN
    RAISE EXCEPTION 'invalid_settings';
  END IF;
  INSERT INTO bot.settings(key, value, updated_at) VALUES (p_key, p_value, now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  RETURN bot_api.get_settings(p_key);
END
$$;

-- Catat gambar yang baru dikirim ke pelanggan (dipanggil workflow setelah node kirim gambar).
-- Data lebih dari 30 hari dibuang.
CREATE OR REPLACE FUNCTION bot_api.record_sent_media(
  p_phone text,
  p_wa_message_id text DEFAULT NULL,
  p_sender text DEFAULT 'bot',
  p_asset_id text DEFAULT NULL,
  p_asset_path text DEFAULT NULL,
  p_caption text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_produk text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_phone text := bot.normalize_phone(p_phone);
  v_id text := coalesce(nullif(trim(coalesce(p_wa_message_id, '')), ''), 'tanpa-id-' || gen_random_uuid());
BEGIN
  IF v_phone = '' THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'empty_phone');
  END IF;
  INSERT INTO bot.sent_media(wa_message_id, customer_phone, sender, asset_id, asset_path, caption, description, produk)
  VALUES (v_id, v_phone, CASE WHEN p_sender = 'owner' THEN 'owner' ELSE 'bot' END,
          nullif(trim(coalesce(p_asset_id, '')), ''), nullif(trim(coalesce(p_asset_path, '')), ''),
          left(nullif(trim(coalesce(p_caption, '')), ''), 1024), left(nullif(trim(coalesce(p_description, '')), ''), 1024),
          nullif(trim(coalesce(p_produk, '')), ''))
  ON CONFLICT (wa_message_id) DO NOTHING;
  DELETE FROM bot.sent_media WHERE sent_at < now() - interval '30 days';
  RETURN jsonb_build_object('recorded', true, 'wa_message_id', v_id);
END
$$;

-- Pesanan lengkap dari chat WhatsApp -> bot.orders (tab Order di dashboard).
-- Dipanggil workflow utama dari dua tempat:
--   sumber 'ai'    : pesan pelanggan yang sudah memuat jumlah per ukuran (mis. "S: 5 pcs, M: 3"),
--                    siapa pun yang kemudian membalas (AI atau owner);
--   sumber 'owner' : owner membalas tiket (dashboard atau WA). Bila balasannya mengonfirmasi order
--                    (p_konfirmasi, mis. "akan kami proses ya orderannya") status jadi 'dikonfirmasi'.
-- p_items = [{"ukuran": "S", "qty": 5}, ...] (ukuran boleh kosong bila hanya total pcs).
-- Nama item diambil dari konteks order (produk, model, warna) di p_konteks atau lead aktif.
-- Satu order chat per pelanggan: order WA-... yang diubah dalam 3 hari terakhir diperbarui
-- (revisi jumlah per ukuran tidak membuat order ganda); harga tetap 0 sampai owner mengisinya.
CREATE OR REPLACE FUNCTION bot_api.catat_order_chat(
  p_phone text,
  p_name text DEFAULT NULL,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_konteks text DEFAULT NULL,
  p_text text DEFAULT NULL,
  p_sumber text DEFAULT 'ai',
  p_konfirmasi boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_phone text := bot.normalize_phone(p_phone);
  v_lead bot.order_leads%ROWTYPE;
  v_order bot.orders%ROWTYPE;
  v_konteks text;
  v_produk text;
  v_nama text;
  v_items jsonb;
  v_notes text;
  v_konfirmasi boolean := coalesce(p_konfirmasi, false);
  v_sumber text := CASE WHEN p_sumber = 'owner' THEN 'owner' ELSE 'ai' END;
  v_created boolean := false;
BEGIN
  IF v_phone = '' THEN
    RETURN jsonb_build_object('saved', false, 'reason', 'empty_phone');
  END IF;

  SELECT * INTO v_lead FROM bot.order_leads WHERE customer_phone = v_phone
  ORDER BY (status IN ('open', 'followed_up')) DESC, updated_at DESC LIMIT 1;
  v_konteks := coalesce(nullif(trim(coalesce(p_konteks, '')), ''), nullif(trim(coalesce(v_lead.konteks_order, '')), ''));

  -- Nama item dari konteks "produk: kaos; model: V-neck; warna: hitam"
  v_produk := nullif(trim(substring(coalesce(v_konteks, '') FROM '(?i)produk\s*:\s*([^;|]+)')), '');
  v_nama := nullif(concat_ws(' ', v_produk,
    nullif(trim(substring(coalesce(v_konteks, '') FROM '(?i)model\s*:\s*([^;|]+)')), ''),
    nullif(trim(substring(coalesce(v_konteks, '') FROM '(?i)warna\s*:\s*([^;|]+)')), '')), '');
  v_nama := coalesce(v_nama, 'Pesanan WhatsApp');

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'name', v_nama || CASE WHEN u <> '' THEN ' (' || u || ')' ELSE '' END,
           'size', u, 'qty', q, 'type', coalesce(lower(v_produk), 'custom'), 'price', 0) ORDER BY ord), '[]'::jsonb)
  INTO v_items
  FROM (
    SELECT upper(trim(coalesce(e->>'ukuran', e->>'size', ''))) AS u,
           CASE WHEN coalesce(e->>'qty', '') ~ '^\d{1,5}$' THEN (e->>'qty')::int END AS q, ord
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END)
         WITH ORDINALITY AS t(e, ord)
  ) x WHERE q > 0;

  v_notes := left(concat_ws(E'\n',
    'Dari chat WhatsApp (' || CASE WHEN v_sumber = 'owner' THEN 'balasan owner' ELSE 'AI' END || ')',
    CASE WHEN v_konteks IS NOT NULL THEN 'Detail: ' || v_konteks END,
    CASE WHEN nullif(trim(coalesce(p_text, '')), '') IS NOT NULL THEN 'Pesan: ' || left(trim(p_text), 300) END), 1000);

  SELECT * INTO v_order FROM bot.orders
  WHERE customer_phone = v_phone AND order_number LIKE 'WA-%'
    AND status IN ('baru', 'dikonfirmasi') AND updated_at > now() - interval '3 days'
  ORDER BY updated_at DESC LIMIT 1 FOR UPDATE;

  IF jsonb_array_length(v_items) = 0 THEN
    -- Tanpa jumlah: hanya konfirmasi owner atas order chat yang sudah tercatat
    IF v_order.id IS NULL OR NOT v_konfirmasi THEN
      RETURN jsonb_build_object('saved', false, 'reason', CASE WHEN v_order.id IS NULL THEN 'belum_ada_jumlah' ELSE 'tidak_ada_perubahan' END);
    END IF;
    UPDATE bot.orders SET status = 'dikonfirmasi', updated_at = now(),
      notes = left(coalesce(notes, '') || E'\nDikonfirmasi owner: ' || left(trim(coalesce(p_text, '')), 200), 2000)
    WHERE id = v_order.id RETURNING * INTO v_order;
  ELSIF v_order.id IS NULL THEN
    INSERT INTO bot.orders(order_number, customer_phone, customer_name, status, items, notes)
    VALUES ('WA-' || to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYMMDD') || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 6)),
            v_phone, coalesce(nullif(trim(coalesce(p_name, '')), ''), v_lead.customer_name),
            CASE WHEN v_konfirmasi THEN 'dikonfirmasi' ELSE 'baru' END, v_items, v_notes)
    RETURNING * INTO v_order;
    v_created := true;
  ELSE
    -- Revisi: ukuran yang disebut diganti, ukuran lain tetap ("S jadi 6 ya" tidak menghapus M/L/XL).
    -- Daftar tanpa ukuran (hanya total pcs) menggantikan semuanya.
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) n WHERE n->>'size' = '') THEN
      SELECT coalesce(jsonb_agg(o), '[]'::jsonb) || v_items INTO v_items
      FROM jsonb_array_elements(v_order.items) o
      WHERE coalesce(o->>'size', '') <> ''
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) n WHERE n->>'size' = o->>'size');
      SELECT jsonb_agg(i ORDER BY coalesce(array_position(ARRAY['XXXS','XXS','XS','S','M','L','XL','XXL','2XL','XXXL','3XL','XXXXL','4XL','5XL','6XL'], i->>'size'), 99))
      INTO v_items FROM jsonb_array_elements(v_items) i;
    END IF;
    UPDATE bot.orders SET
      items = v_items,
      customer_name = coalesce(nullif(trim(coalesce(p_name, '')), ''), customer_name),
      status = CASE WHEN v_konfirmasi THEN 'dikonfirmasi' ELSE status END,
      notes = left(v_notes || coalesce(substring(notes FROM E'\nDikonfirmasi owner:[^\n]*'), ''), 2000),
      updated_at = now()
    WHERE id = v_order.id RETURNING * INTO v_order;
  END IF;

  RETURN jsonb_build_object('saved', true, 'created', v_created, 'order_number', v_order.order_number,
    'status', v_order.status, 'pcs', (SELECT coalesce(sum((i->>'qty')::int), 0) FROM jsonb_array_elements(v_order.items) i),
    'items', v_order.items);
END
$$;

-- Konteks gambar untuk pesan pelanggan: gambar admin yang di-reply (quote) pelanggan
-- (p_context_id = context.id pesan WhatsApp) dan gambar terakhir yang admin kirim (maks 3 hari).
CREATE OR REPLACE FUNCTION bot_api.media_context(p_phone text, p_context_id text DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = bot, public
AS $$
  WITH m AS (
    SELECT * FROM bot.sent_media WHERE customer_phone = bot.normalize_phone(p_phone)
  ), j AS (
    SELECT m.wa_message_id, jsonb_build_object('pengirim', CASE WHEN m.sender = 'owner' THEN 'owner' ELSE 'admin' END,
      'asset_id', coalesce(m.asset_id, ''), 'asset_path', coalesce(m.asset_path, ''), 'caption', coalesce(m.caption, ''),
      'deskripsi', coalesce(m.description, ''), 'produk', coalesce(m.produk, ''),
      'menit_lalu', floor(extract(epoch FROM now() - m.sent_at) / 60)::int) AS g, m.sent_at
    FROM m
  )
  SELECT jsonb_build_object(
    'membalas_pesan', nullif(trim(coalesce(p_context_id, '')), '') IS NOT NULL,
    'gambar_dikutip', (SELECT g FROM j WHERE j.wa_message_id = nullif(trim(coalesce(p_context_id, '')), '')),
    'gambar_terakhir', (SELECT g FROM j WHERE j.sent_at > now() - interval '3 days' ORDER BY j.sent_at DESC LIMIT 1)
  )
$$;

-- ===================== Integrasi SPK aplikasi SaViOr (hanya baca) =====================
-- Bot membaca tabel SaViOr di database yang sama (public.invoices, public.production_orders,
-- public.production_spk) lewat fungsi SECURITY DEFINER milik role bot. Izin baca per kolom diberikan
-- sekali oleh superuser SaViOr: make db-grant-savior (scripts/db-grant-savior.sh). Tanpa izin itu, atau
-- bila tabel SaViOr belum ada, fungsi di bawah mengembalikan data kosong dan bot tetap berjalan.
-- Data per pelanggan (progress projek) hanya dikembalikan untuk nomor WhatsApp yang cocok dan TIDAK
-- disimpan di Qdrant; yang masuk Qdrant hanya rekap contoh projek tanpa nama/nomor pelanggan.

-- Nomor WhatsApp format 62xxxxxxxxxx: "0812-..." / "+62 812 ..." / "812..." -> "62812..."
CREATE OR REPLACE FUNCTION bot.phone_wa(p_phone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE WHEN d LIKE '0%' THEN '62' || substr(d, 2) WHEN d LIKE '8%' THEN '62' || d ELSE d END
  FROM (SELECT regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') AS d) x
$$;

-- Ringkasan isi SPK (production_spk.data) yang aman dipakai bot: jenis, model, bahan, warna,
-- sablon/bordir, posisi sablon, ukuran + qty. Catatan desain, nama/nomor punggung, label merk,
-- dan gambar tidak ikut (bisa memuat nama orang atau merek pelanggan).
CREATE OR REPLACE FUNCTION bot.spk_ringkas(p jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'jenis_order', nullif(trim(p->>'jenisOrder'), ''),
    'model', nullif(trim(p->>'model'), ''),
    'bahan', nullif(trim(p->>'jenisBahan'), ''),
    'warna', nullif(trim(p->>'warnaBahan'), ''),
    'sablon', nullif(trim(p->>'jenisSablon'), ''),
    'posisi_sablon', coalesce(
      nullif(concat_ws(', ', VARIADIC ARRAY(
        SELECT nullif(trim(e->>'posisi'), '')
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p->'sablonItems') = 'array' THEN p->'sablonItems' ELSE '[]'::jsonb END) e)), ''),
      nullif(trim(p->>'posisiSablon'), '')),
    'ukuran', nullif(concat_ws(', ', VARIADIC ARRAY(
      SELECT trim(concat_ws(' ', nullif(trim(e->>'group'), ''), trim(e->>'size')))
             || CASE WHEN coalesce(trim(e->>'qty'), '') <> '' THEN ': ' || trim(e->>'qty') ELSE '' END
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p->'sizes') = 'array' THEN p->'sizes' ELSE '[]'::jsonb END) e
      WHERE coalesce(trim(e->>'size'), '') <> '')), '')
  ))
$$;

-- Projek produksi milik SATU pelanggan (dicocokkan dari nomor WhatsApp di invoice SaViOr), dipanggil
-- receive_customer. Projek yang masih jalan dulu (deadline terdekat), lalu yang selesai <= 365 hari.
-- Dihitung langsung saat pesan masuk, jadi tahap/progress/telat selalu terbaru.
CREATE OR REPLACE FUNCTION bot.projek_savior(p_phone text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_phone text := bot.phone_wa(p_phone);
  v_today date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_out jsonb;
BEGIN
  IF length(v_phone) < 8 THEN
    RETURN '[]'::jsonb;
  END IF;
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.selesai, x.deadline), '[]'::jsonb) INTO v_out
  FROM (
    SELECT po.status = 'done' AS selesai, po.deadline,
      jsonb_strip_nulls(jsonb_build_object(
        'nama_projek', po.product_type,
        'no_invoice', i.invoice_no,
        'qty', po.quantity,
        'status', CASE WHEN po.status = 'done' THEN 'selesai'
                       WHEN coalesce(po.progress, 0) <= 0 THEN 'antri produksi'
                       ELSE 'sedang dikerjakan' END,
        'tahap', CASE WHEN po.status = 'done' THEN 'Selesai'
                      WHEN coalesce(po.progress, 0) <= 0 THEN 'Antri potong'
                      WHEN po.division = 'Packing' THEN 'QC, Packing'
                      ELSE po.division END,
        'progress_persen', po.progress,
        'deadline', d.tgl,
        'sisa_hari', CASE WHEN po.status <> 'done' AND d.tgl >= v_today THEN d.tgl - v_today END,
        'telat', po.status <> 'done' AND d.tgl < v_today,
        'telat_hari', CASE WHEN po.status <> 'done' AND d.tgl < v_today THEN v_today - d.tgl END,
        'selesai_pada', CASE WHEN po.status = 'done' THEN (po.updated_at AT TIME ZONE 'Asia/Jakarta')::date END,
        'spk', nullif(s.ringkas, '{}'::jsonb)
      )) AS j
    FROM public.production_orders po
    JOIN public.invoices i ON i.id = po.invoice_id
    CROSS JOIN LATERAL (SELECT (po.deadline AT TIME ZONE 'Asia/Jakarta')::date AS tgl) d
    LEFT JOIN LATERAL (
      SELECT bot.spk_ringkas(sp.data) AS ringkas
      FROM public.production_spk sp
      WHERE sp.production_order_id = po.id OR (sp.production_order_id IS NULL AND sp.invoice_id = po.invoice_id)
      ORDER BY (sp.production_order_id IS NOT NULL) DESC, sp.updated_at DESC
      LIMIT 1
    ) s ON true
    WHERE bot.phone_wa(i.whatsapp) = v_phone
      AND po.status <> 'draft'
      AND (po.status <> 'done' OR po.updated_at > now() - interval '365 days')
    ORDER BY po.status = 'done', po.deadline
    LIMIT 10
  ) x;
  RETURN v_out;
EXCEPTION WHEN undefined_table OR undefined_column OR insufficient_privilege THEN
  RETURN '[]'::jsonb;
END
$$;

-- Sinkron harian SPK -> knowledge Qdrant (workflow n8n "Sinkron SPK ke Knowledge"): satu baris per SPK
-- yang tidak draft dan diubah dalam p_bulan bulan terakhir, TANPA nama/nomor pelanggan, judul projek,
-- invoice, catatan, atau gambar. Pengelompokan per jenis/model/bahan/sablon dilakukan di workflow.
CREATE OR REPLACE FUNCTION bot_api.spk_knowledge(p_bulan integer DEFAULT 24)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = bot, public
AS $$
DECLARE
  v_items jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(t.j ORDER BY t.waktu DESC), '[]'::jsonb) INTO v_items
  FROM (
    SELECT DISTINCT ON (sp.id) sp.updated_at AS waktu,
      jsonb_strip_nulls((bot.spk_ringkas(sp.data) - 'ukuran') || jsonb_build_object(
        'spk_id', sp.id,
        'ukuran', to_jsonb(ARRAY(
          SELECT q.size FROM (
            SELECT trim(e->>'size') AS size, min(o) AS o
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(sp.data->'sizes') = 'array' THEN sp.data->'sizes' ELSE '[]'::jsonb END) WITH ORDINALITY z(e, o)
            WHERE coalesce(trim(e->>'size'), '') <> ''
            GROUP BY 1
          ) q ORDER BY q.o)),
        'qty', po.quantity,
        'selesai', po.status = 'done',
        'bulan', to_char(sp.updated_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM')
      )) AS j
    FROM public.production_spk sp
    JOIN public.production_orders po
      ON po.id = sp.production_order_id OR (sp.production_order_id IS NULL AND po.invoice_id = sp.invoice_id)
    WHERE po.status <> 'draft'
      AND sp.updated_at > now() - make_interval(months => greatest(1, least(coalesce(p_bulan, 24), 120)))
    ORDER BY sp.id, (po.id = sp.production_order_id) DESC NULLS LAST
  ) t;
  RETURN jsonb_build_object('ok', true, 'items', v_items, 'generated_at', now());
EXCEPTION WHEN undefined_table OR undefined_column OR insufficient_privilege THEN
  RETURN jsonb_build_object('ok', false, 'error', SQLERRM, 'items', '[]'::jsonb);
END
$$;

GRANT USAGE ON SCHEMA bot_api TO n8n_bot;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA bot_api TO n8n_bot;
ALTER DEFAULT PRIVILEGES IN SCHEMA bot_api GRANT EXECUTE ON FUNCTIONS TO n8n_bot;

NOTIFY pgrst, 'reload schema';
