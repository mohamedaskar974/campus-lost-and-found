-- ============================================================================
-- CRESCENT RECLAIM - SUPABASE & NEON CLOUD POSTGRESQL SCHEMA (v2.1)
-- General Campus Support & Complaint Register System (No Personal Contacts)
-- ============================================================================

-- 1. Items Table
CREATE TABLE IF NOT EXISTS public.items (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('lost', 'found')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'claim_pending', 'finder_reported', 'reunited')),
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    "desc" TEXT NOT NULL,
    zone TEXT NOT NULL,
    exact_spot TEXT NOT NULL,
    photo_url TEXT NOT NULL DEFAULT '',
    photo_removed BOOLEAN DEFAULT FALSE,
    handover_code TEXT,
    verified_by TEXT,
    reunited_at TIMESTAMPTZ,
    reporter_name TEXT NOT NULL,
    reporter_email TEXT NOT NULL,
    reporter_phone TEXT,
    reporter_reg TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Claims Table (For Found Items claimed by Owner)
CREATE TABLE IF NOT EXISTS public.claims (
    id TEXT PRIMARY KEY,
    claim_code TEXT,
    item_id TEXT NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
    claimant_name TEXT NOT NULL,
    claimant_reg TEXT NOT NULL,
    claimant_email TEXT NOT NULL,
    claimant_phone TEXT NOT NULL,
    proof_details TEXT NOT NULL,
    preferred_desk TEXT,
    preferred_time TEXT,
    id_proof_type TEXT,
    status TEXT DEFAULT 'pending',
    verified_by TEXT,
    handover_notes TEXT,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Finder Handover Reports Table (For Lost Items found by Someone)
CREATE TABLE IF NOT EXISTS public.handover_reports (
    id TEXT PRIMARY KEY,
    handover_code TEXT NOT NULL,
    item_id TEXT NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
    finder_name TEXT NOT NULL,
    finder_reg TEXT,
    finder_email TEXT NOT NULL,
    finder_phone TEXT NOT NULL,
    holding_location TEXT NOT NULL,
    preferred_time TEXT NOT NULL,
    item_condition TEXT,
    notes TEXT,
    status TEXT DEFAULT 'pending',
    shared_at TIMESTAMPTZ,
    shared_message TEXT,
    verified_by TEXT,
    handover_notes TEXT,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. Email Outbound Audit Logs Table
CREATE TABLE IF NOT EXISTS public.email_logs (
    id TEXT PRIMARY KEY,
    recipient_email TEXT NOT NULL,
    recipient_name TEXT,
    recipient_role TEXT,
    subject TEXT NOT NULL,
    item_id TEXT,
    item_title TEXT,
    body_text TEXT,
    body_html TEXT,
    delivery_status TEXT DEFAULT 'logged_only',
    delivery_error TEXT,
    sent_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. Contact Messages / Complaints Table (From Contact & Procedure Page)
CREATE TABLE IF NOT EXISTS public.contact_messages (
    id TEXT PRIMARY KEY,
    complaint_code TEXT,
    category TEXT DEFAULT 'complaint',
    sender_name TEXT NOT NULL,
    sender_reg TEXT,
    sender_email TEXT NOT NULL,
    sender_phone TEXT,
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    item_ref TEXT,
    status TEXT DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved')),
    team_notes TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5b. Realtime Sync Version Table (Fast cross-instance update detection)
CREATE TABLE IF NOT EXISTS public.sync_state (
    id INTEGER PRIMARY KEY,
    version BIGINT NOT NULL DEFAULT 1,
    last_event TEXT DEFAULT 'init',
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO public.sync_state (id, version, last_event, updated_at)
VALUES (1, 1, 'init', NOW())
ON CONFLICT (id) DO NOTHING;

-- 6. Team Members / Website Holders Directory Table
CREATE TABLE IF NOT EXISTS public.team_members (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    department TEXT,
    desk_location TEXT,
    email TEXT NOT NULL,
    phone TEXT,
    availability TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. Seed Default General Support Team (Email & Complaint Register Only — No Phone Numbers)
INSERT INTO public.team_members (id, name, role, department, desk_location, email, phone, availability, is_active)
VALUES
('team-1', 'General Support Team', 'Lost & Found Support', 'Campus Support Desk', 'Email & Complaint Register Support', 'support@crescent.education', '', 'Email Response: Mon–Sat', TRUE),
('team-2', 'Claims Verification Desk', 'Ownership Review Team', 'Verification Support', 'Submit via Claim Form / Complaint Box', 'claims@crescent.education', '', 'Email & Ticket Review Daily', TRUE),
('team-3', 'Handover Coordination Desk', 'Safe Return Support', 'Handover Operations', 'Use Handover Form or Complaint Register', 'handover@crescent.education', '', 'Email & Ticket Support Daily', TRUE)
ON CONFLICT (id) DO NOTHING;

-- 8. Seed Verified Campus Items
INSERT INTO public.items (id, type, status, category, title, "desc", zone, exact_spot, photo_url, photo_removed, reporter_name, reporter_email, reporter_phone, reporter_reg)
VALUES
('item-101', 'found', 'active', 'Electronics', 'Casio fx-991EX Classwiz Calculator', 'Found on study table in silent reading zone. Has blue anime sticker on the back cover.', 'Central Library', '2nd Floor Table 14', 'https://images.unsplash.com/photo-1594980596870-8aa52a78d8cd?q=80&w=600&auto=format&fit=crop', FALSE, 'Campus Support Desk', 'support@crescent.education', '', 'SUP-DESK-01'),
('item-102', 'found', 'active', 'Cards', 'Crescent Student ID Card (II B.Sc CS)', 'Blue lanyard with Crescent crest. Kept safely at the Canteen billing counter.', 'Main Canteen', 'Juice Counter Table', 'https://images.unsplash.com/photo-1589829545856-d10d557cf95f?q=80&w=600&auto=format&fit=crop', FALSE, 'Campus Support Desk', 'support@crescent.education', '', 'SUP-DESK-02'),
('item-103', 'lost', 'active', 'Keys', 'Yamaha Bike Keys with Crescent Lanyard', 'Set of 2 keys with black rubber head.', 'Campus Parking', 'Gate 2 Shed', 'https://images.unsplash.com/photo-1582139329536-e7284fece509?q=80&w=600&auto=format&fit=crop', FALSE, 'Verified Campus Member', 'claims@crescent.education', '', 'SUP-DESK-03'),
('item-104', 'found', 'active', 'Bottles', 'Milton Thermosteel Black Water Bottle (750ml)', 'Matte black insulated bottle with a small dent at bottom rim. Kept safe for verified return.', 'Sports Complex', 'Badminton Court 1 Bench', 'https://images.unsplash.com/photo-1602143407151-7111542de6e8?q=80&w=600&auto=format&fit=crop', FALSE, 'Campus Support Desk', 'handover@crescent.education', '', 'SUP-DESK-04')
ON CONFLICT (id) DO NOTHING;

-- 9. Performance Indexes
CREATE INDEX IF NOT EXISTS idx_items_created_at ON public.items (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_type_status ON public.items (type, status);
CREATE INDEX IF NOT EXISTS idx_claims_item_id ON public.claims (item_id);
CREATE INDEX IF NOT EXISTS idx_claims_status ON public.claims (status);
CREATE INDEX IF NOT EXISTS idx_handovers_item_id ON public.handover_reports (item_id);
CREATE INDEX IF NOT EXISTS idx_handovers_status ON public.handover_reports (status);
CREATE INDEX IF NOT EXISTS idx_messages_status_created ON public.contact_messages (status, created_at DESC);

-- 10. Row Level Security (Supabase Best Practice)
-- Backend Node server connects via direct Postgres role (SUPABASE_DB_URL / DATABASE_URL),
-- which bypasses anon/authenticated API exposure while keeping Data API locked down.
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.handover_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_state ENABLE ROW LEVEL SECURITY;

-- Public read policies only for non-sensitive catalog tables if Data API is enabled:
DROP POLICY IF EXISTS "Public read team_members" ON public.team_members;
CREATE POLICY "Public read team_members" ON public.team_members
    FOR SELECT TO anon, authenticated
    USING (is_active = TRUE);

DROP POLICY IF EXISTS "Public read sync_state" ON public.sync_state;
CREATE POLICY "Public read sync_state" ON public.sync_state
    FOR SELECT TO anon, authenticated
    USING (TRUE);

-- Enable Supabase Realtime broadcast for live updates (safe if publication exists)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.items; EXCEPTION WHEN duplicate_object THEN NULL; END;
        BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.claims; EXCEPTION WHEN duplicate_object THEN NULL; END;
        BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.handover_reports; EXCEPTION WHEN duplicate_object THEN NULL; END;
        BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.contact_messages; EXCEPTION WHEN duplicate_object THEN NULL; END;
        BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.sync_state; EXCEPTION WHEN duplicate_object THEN NULL; END;
    END IF;
END $$;
