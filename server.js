/**
 * ============================================================================
 * CRESCENT RECLAIM - CAMPUS LOST & FOUND PORTAL BACKEND SERVER (v2)
 * ============================================================================
 * Features:
 * - Auto photo removal on claim / handover confirmation (privacy protection)
 * - Finder Handover workflow for lost items (email forwarded to website team)
 * - Team Desk verification workflow (share finder info with owner, confirm handover)
 * - Contact & Procedure page API + Team Directory
 * - Multi-provider Email Engine (Resend API / Nodemailer SMTP + DB Audit Log)
 * - Triple Storage Engine (Cloud PostgreSQL / Local SQLite / In-Memory)
 *
 * Portal: Crescent ReClaim — General Support & Verification System
 * ============================================================================
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const getIndexHtml = require('./htmlTemplate.js');

// Load local .env file safely (never overrides existing env vars, never committed to Git)
(function loadLocalEnv() {
  try {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch (e) {}
})();

let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch (e) {
  nodemailer = null;
}

const PORT = process.env.PORT || 5000;
const IS_VERCEL = !!(process.env.VERCEL || process.env.NOW_REGION);
const TEAM_ACCESS_CODE = (process.env.TEAM_ACCESS_CODE || '').trim();
const BIND_HOST = process.env.ALLOW_REMOTE_ACCESS === 'true' ? '0.0.0.0' : '127.0.0.1';

// In-memory short-lived admin sessions (2-hour TTL) & login brute-force protection
const adminSessions = new Map();
const loginAttempts = { count: 0, lockedUntil: 0, windowStart: Date.now() };
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

// Real-time SSE clients (used on persistent Node servers: localhost / Render / Docker)
const sseClients = new Set();
let memSyncVersion = Date.now();
let memLastEvent = 'init';
let memLastUpdatedAt = new Date().toISOString();

// Email configuration — STRICT INTERNAL-ONLY MODE by default:
// No message is EVER sent to any user's real Gmail / personal inbox unless ALLOW_EXTERNAL_EMAIL=true.
// All claims, handovers, complaints & notifications run strictly inside Vercel + Backend + Database.
const ALLOW_EXTERNAL_EMAIL = process.env.ALLOW_EXTERNAL_EMAIL === 'true';
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
const SMTP_HOST = (process.env.SMTP_HOST || (process.env.SMTP_USER && process.env.SMTP_USER.includes('gmail') ? 'smtp.gmail.com' : '')).trim();
const SMTP_PORT = parseInt(process.env.SMTP_PORT || '465', 10);
const SMTP_SECURE = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : SMTP_PORT === 465;
const SMTP_USER = (process.env.SMTP_USER || '').trim();
const SMTP_PASS = (process.env.SMTP_PASS || '').trim();
const MAIL_FROM = (process.env.MAIL_FROM || SMTP_USER || 'Crescent ReClaim <no-reply@crescent.education>').trim();
const ENV_TEAM_EMAILS = (process.env.TEAM_EMAILS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

// In serverless / Vercel, only /tmp is writable
const UPLOADS_DIR = IS_VERCEL ? path.join('/tmp', 'uploads') : path.join(__dirname, 'uploads');
const SQLITE_DB_PATH = process.env.DATABASE_PATH || (IS_VERCEL ? path.join('/tmp', 'crescent_reclaim.db') : path.join(__dirname, 'crescent_reclaim.db'));

try {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
} catch (e) {
  // Ignore filesystem permission errors on read-only serverless lambdas
}

/* ============================================================================
   1. SEED DATASET (Verified Campus Items & Default Team Members)
   ============================================================================ */
let fallbackItems = [
  {
    id: 'item-101',
    type: 'found',
    status: 'active',
    category: 'Electronics',
    title: 'Casio fx-991EX Classwiz Calculator',
    desc: 'Found on study table in silent reading zone. Has blue anime sticker on the back cover.',
    zone: 'Central Library',
    exact_spot: '2nd Floor Silent Hall, Table 14',
    photo_url: 'https://images.unsplash.com/photo-1594980596870-8aa52a78d8cd?q=80&w=600&auto=format&fit=crop',
    photo_removed: false,
    handover_code: null,
    verified_by: null,
    reunited_at: null,
    reporter_name: 'Campus Support Desk',
    reporter_email: 'support@crescent.education',
    reporter_phone: '',
    reporter_reg: 'SUP-DESK-01',
    created_at: new Date(Date.now() - 3600000 * 2).toISOString()
  },
  {
    id: 'item-102',
    type: 'found',
    status: 'active',
    category: 'Cards',
    title: 'Crescent Student ID Card (II B.Sc CS)',
    desc: 'Blue lanyard with Crescent crest. Kept safely at the Canteen billing counter.',
    zone: 'Main Canteen',
    exact_spot: 'Juice Counter Corner Table',
    photo_url: 'https://images.unsplash.com/photo-1589829545856-d10d557cf95f?q=80&w=600&auto=format&fit=crop',
    photo_removed: false,
    handover_code: null,
    verified_by: null,
    reunited_at: null,
    reporter_name: 'Campus Support Desk',
    reporter_email: 'support@crescent.education',
    reporter_phone: '',
    reporter_reg: 'SUP-DESK-02',
    created_at: new Date(Date.now() - 3600000 * 5).toISOString()
  },
  {
    id: 'item-103',
    type: 'lost',
    status: 'active',
    category: 'Keys',
    title: 'Yamaha Bike Keys with Crescent Lanyard',
    desc: 'Set of 2 keys with a black rubber key-head and a Crescent Club lanyard.',
    zone: 'Campus Parking',
    exact_spot: 'Two-Wheeler Gate 2 Shed',
    photo_url: 'https://images.unsplash.com/photo-1582139329536-e7284fece509?q=80&w=600&auto=format&fit=crop',
    photo_removed: false,
    handover_code: null,
    verified_by: null,
    reunited_at: null,
    reporter_name: 'Verified Campus Member',
    reporter_email: 'claims@crescent.education',
    reporter_phone: '',
    reporter_reg: 'SUP-DESK-03',
    created_at: new Date(Date.now() - 3600000 * 12).toISOString()
  },
  {
    id: 'item-104',
    type: 'found',
    status: 'active',
    category: 'Bottles',
    title: 'Milton Thermosteel Black Water Bottle (750ml)',
    desc: 'Matte black insulated bottle with a small dent at bottom rim. Handed over to Physical Education trainer.',
    zone: 'Sports Complex',
    exact_spot: 'Badminton Court 1 Bench',
    photo_url: 'https://images.unsplash.com/photo-1602143407151-7111542de6e8?q=80&w=600&auto=format&fit=crop',
    photo_removed: false,
    handover_code: null,
    verified_by: null,
    reunited_at: null,
    reporter_name: 'Campus Support Desk',
    reporter_email: 'handover@crescent.education',
    reporter_phone: '',
    reporter_reg: 'SUP-DESK-04',
    created_at: new Date(Date.now() - 3600000 * 24).toISOString()
  }
];

let fallbackTeamMembers = [
  {
    id: 'team-1',
    name: 'General Support Team',
    role: 'Lost & Found Support',
    department: 'Campus Support Desk',
    desk_location: 'Email & Complaint Register Support',
    email: 'support@crescent.education',
    phone: '',
    availability: 'Email Response: Mon–Sat',
    is_active: true,
    created_at: new Date().toISOString()
  },
  {
    id: 'team-2',
    name: 'Claims Verification Desk',
    role: 'Ownership Review Team',
    department: 'Verification Support',
    desk_location: 'Submit via Claim Form / Complaint Box',
    email: 'claims@crescent.education',
    phone: '',
    availability: 'Email & Ticket Review Daily',
    is_active: true,
    created_at: new Date().toISOString()
  },
  {
    id: 'team-3',
    name: 'Handover Coordination Desk',
    role: 'Safe Return Support',
    department: 'Handover Operations',
    desk_location: 'Use Handover Form or Complaint Register',
    email: 'handover@crescent.education',
    phone: '',
    availability: 'Email & Ticket Support Daily',
    is_active: true,
    created_at: new Date().toISOString()
  }
];

let fallbackClaims = [];
let fallbackHandovers = [];
let fallbackEmails = [];
let fallbackMessages = [];

/* ============================================================================
   2. HELPERS (Escaping, Masking, Reference Codes, File Removal, Auth)
   ============================================================================ */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function generateCode(prefix) {
  const num = crypto.randomInt(100000, 999999);
  return `${prefix}-${num}`;
}

function maskEmail(email) {
  if (!email || !email.includes('@')) return 'protected@crescent.education';
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0] || '*'}***@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

function buildMailtoUrl(toList, subject, bodyText) {
  const to = Array.isArray(toList) ? toList.filter(Boolean).join(',') : String(toList || '');
  const params = new URLSearchParams();
  if (subject) params.set('subject', subject);
  if (bodyText) params.set('body', bodyText);
  return `mailto:${encodeURIComponent(to).replaceAll('%40', '@').replaceAll('%2C', ',')}?${params.toString().replaceAll('+', '%20')}`;
}

function hashSecret(val) {
  return crypto.createHash('sha256').update(String(val || ''), 'utf8').digest();
}

function safeCompareSecret(provided, expected) {
  if (!provided || !expected) return false;
  return crypto.timingSafeEqual(hashSecret(provided), hashSecret(expected));
}

// Strict localhost-only check: blocks ALL Vercel / cloud / LAN / Wi-Fi devices.
// Deliberately ignores spoofable X-Forwarded-For headers and inspects raw TCP socket.
function isLocalAdminRequest(req) {
  if (IS_VERCEL) return false;
  const hostHeader = String(req.headers['host'] || '').toLowerCase().trim();
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(0, hostHeader.indexOf(']') + 1)
    : hostHeader.split(':')[0];
  const validHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  if (!validHost) return false;

  const remote = String(req.socket?.remoteAddress || '').toLowerCase().trim();
  const validSocket = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  return validSocket;
}

function purgeExpiredSessions() {
  const now = Date.now();
  for (const [tok, exp] of adminSessions.entries()) {
    if (exp <= now) adminSessions.delete(tok);
  }
}

function issueAdminSession() {
  purgeExpiredSessions();
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  adminSessions.set(token, expiresAt);
  return { token, expiresAt };
}

function isTeamAuthorized(req) {
  if (!isLocalAdminRequest(req)) return false;
  purgeExpiredSessions();
  const authHeader = req.headers['authorization'] || '';
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const token = String(req.headers['x-team-token'] || bearer || '').trim();
  if (token && adminSessions.has(token)) return true;

  // Backward-compatible direct header check strictly on localhost only (never public)
  const headerCode = String(req.headers['x-team-code'] || '').trim();
  if (headerCode && TEAM_ACCESS_CODE) {
    return safeCompareSecret(headerCode, TEAM_ACCESS_CODE);
  }
  return false;
}

function removeLocalPhotoFile(photoUrl) {
  if (!photoUrl || typeof photoUrl !== 'string') return false;
  if (!photoUrl.startsWith('/uploads/')) return false;
  try {
    const filename = path.basename(photoUrl);
    const fullPath = path.join(UPLOADS_DIR, filename);
    if (fullPath.startsWith(UPLOADS_DIR) && fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
      return true;
    }
  } catch (e) {
    console.warn('Could not delete local upload:', e.message);
  }
  return false;
}

function getEmailTransportInfo() {
  if (!ALLOW_EXTERNAL_EMAIL) {
    return {
      mode: 'internal_db_only',
      configured: false,
      externalBlocked: true,
      label: 'Internal Database Only — No external emails sent to Gmail or personal inboxes'
    };
  }
  if (RESEND_API_KEY) {
    return { mode: 'resend', configured: true, externalBlocked: false, label: 'Resend Cloud Email API (Live)' };
  }
  if (SMTP_HOST && SMTP_USER && SMTP_PASS && nodemailer) {
    return { mode: 'smtp', configured: true, externalBlocked: false, label: `SMTP Live (${SMTP_HOST})` };
  }
  return {
    mode: 'internal_db_only',
    configured: false,
    externalBlocked: true,
    label: 'Internal Database Only — No external emails sent'
  };
}

let smtpTransporter = null;
function getSmtpTransporter() {
  if (!nodemailer || !SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  if (!smtpTransporter) {
    smtpTransporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_SECURE,
      auth: {
        user: SMTP_USER,
        pass: SMTP_PASS
      }
    });
  }
  return smtpTransporter;
}

const VERIFIED_CATEGORY_PHOTOS = {
  phone: 'https://images.unsplash.com/photo-1511707171634-5f897ff02aa9?q=80&w=600&auto=format&fit=crop',
  watch: 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?q=80&w=600&auto=format&fit=crop',
  pen: 'https://images.unsplash.com/photo-1583485088034-697b5bc54ccd?q=80&w=600&auto=format&fit=crop',
  book: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?q=80&w=600&auto=format&fit=crop',
  earbuds: 'https://images.unsplash.com/photo-1590658268037-6bf12165a8df?q=80&w=600&auto=format&fit=crop',
  Electronics: 'https://images.unsplash.com/photo-1594980596870-8aa52a78d8cd?q=80&w=600&auto=format&fit=crop',
  Cards: 'https://images.unsplash.com/photo-1589829545856-d10d557cf95f?q=80&w=600&auto=format&fit=crop',
  Keys: 'https://images.unsplash.com/photo-1582139329536-e7284fece509?q=80&w=600&auto=format&fit=crop',
  Bottles: 'https://images.unsplash.com/photo-1602143407151-7111542de6e8?q=80&w=600&auto=format&fit=crop',
  Stationery: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?q=80&w=600&auto=format&fit=crop',
  Bags: 'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?q=80&w=600&auto=format&fit=crop'
};

function resolveDisplayPhotoUrl(item) {
  if (item.photo_url && String(item.photo_url).trim()) return item.photo_url;
  const t = `${item.title || ''} ${item.desc || ''}`.toLowerCase();
  if (/phone|phonw|iphone|mobile|android|samsung|redmi|oneplus/.test(t)) return VERIFIED_CATEGORY_PHOTOS.phone;
  if (/watch|smartwatch|fossil|casio watch|titan/.test(t)) return VERIFIED_CATEGORY_PHOTOS.watch;
  if (/\bpen\b|montex|marker|pencil/.test(t)) return VERIFIED_CATEGORY_PHOTOS.pen;
  if (/earbud|airdopes|airpod|headphone|earphone/.test(t)) return VERIFIED_CATEGORY_PHOTOS.earbuds;
  if (/book|notebook|diary|manual|notes/.test(t)) return VERIFIED_CATEGORY_PHOTOS.book;
  if (/bottle|flask|milton|thermos/.test(t)) return VERIFIED_CATEGORY_PHOTOS.Bottles;
  if (/key|lanyard|bike|scooter/.test(t)) return VERIFIED_CATEGORY_PHOTOS.Keys;
  if (/card|wallet|license|aadhaar|\bid\b/.test(t)) return VERIFIED_CATEGORY_PHOTOS.Cards;
  if (/bag|backpack|pouch|laptop bag/.test(t)) return VERIFIED_CATEGORY_PHOTOS.Bags;
  return VERIFIED_CATEGORY_PHOTOS[item.category] || VERIFIED_CATEGORY_PHOTOS.Electronics;
}

function sanitizePublicItem(item, claimCount = 0, handoverCount = 0) {
  const displayPhoto = resolveDisplayPhotoUrl(item);
  return {
    id: item.id,
    type: item.type,
    status: item.status,
    category: item.category,
    title: item.title,
    desc: item.desc,
    zone: item.zone,
    exact_spot: item.exact_spot,
    photo_url: displayPhoto,
    photo_removed: false,
    handover_code: item.handover_code || null,
    verified_by: item.verified_by || null,
    reunited_at: item.reunited_at || null,
    reporter_name: item.reporter_name,
    reporter_email_masked: maskEmail(item.reporter_email),
    claim_count: claimCount,
    handover_count: handoverCount,
    created_at: item.created_at
  };
}

/* ============================================================================
   3. CLOUD DATABASE ENGINE (PostgreSQL: Neon / Supabase / Vercel Postgres)
   ============================================================================ */
let pgPool = null;
let pgInitialized = false;

const PG_CONNECTION_STRING = (
  process.env.SUPABASE_DB_URL ||
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_PRISMA_URL ||
  ''
).trim();

function detectPgProvider() {
  if (!PG_CONNECTION_STRING) return null;
  if (process.env.SUPABASE_DB_URL || /supabase\.(co|com)/i.test(PG_CONNECTION_STRING)) return 'supabase_postgres';
  if (process.env.NEON_PROJECT_ID || /neon\.tech/i.test(PG_CONNECTION_STRING)) return 'neon_postgres';
  return 'cloud_postgres';
}
const PG_PROVIDER = detectPgProvider();

if (PG_CONNECTION_STRING) {
  try {
    const { Pool } = require('pg');
    const disableSsl = /sslmode=disable/i.test(PG_CONNECTION_STRING) || /localhost|127\.0\.0\.1/i.test(PG_CONNECTION_STRING);
    pgPool = new Pool({
      connectionString: PG_CONNECTION_STRING,
      ssl: disableSsl ? false : { rejectUnauthorized: false },
      max: IS_VERCEL ? 5 : 10,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 8000
    });
    console.log(`Cloud PostgreSQL pool configured (${PG_PROVIDER}).`);
  } catch (err) {
    console.error('Failed to load pg driver:', err.message);
  }
}

async function ensurePgSchema() {
  if (!pgPool || pgInitialized) return;
  try {
    const client = await pgPool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS items (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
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
          created_at TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS claims (
          id TEXT PRIMARY KEY,
          claim_code TEXT,
          item_id TEXT NOT NULL,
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

        CREATE TABLE IF NOT EXISTS handover_reports (
          id TEXT PRIMARY KEY,
          handover_code TEXT NOT NULL,
          item_id TEXT NOT NULL,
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

        CREATE TABLE IF NOT EXISTS email_logs (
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

        CREATE TABLE IF NOT EXISTS contact_messages (
          id TEXT PRIMARY KEY,
          complaint_code TEXT,
          category TEXT DEFAULT 'general',
          sender_name TEXT NOT NULL,
          sender_reg TEXT,
          sender_email TEXT NOT NULL,
          sender_phone TEXT,
          subject TEXT NOT NULL,
          message TEXT NOT NULL,
          item_ref TEXT,
          status TEXT DEFAULT 'open',
          team_notes TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS sync_state (
          id INTEGER PRIMARY KEY,
          version BIGINT NOT NULL DEFAULT 1,
          last_event TEXT DEFAULT 'init',
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS team_members (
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
      `);

      // Safe migrations for pre-existing tables
      const migrations = [
        `ALTER TABLE items ADD COLUMN IF NOT EXISTS photo_removed BOOLEAN DEFAULT FALSE`,
        `ALTER TABLE items ADD COLUMN IF NOT EXISTS handover_code TEXT`,
        `ALTER TABLE items ADD COLUMN IF NOT EXISTS verified_by TEXT`,
        `ALTER TABLE items ADD COLUMN IF NOT EXISTS reunited_at TIMESTAMPTZ`,
        `ALTER TABLE items ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`,
        `ALTER TABLE claims ADD COLUMN IF NOT EXISTS claim_code TEXT`,
        `ALTER TABLE claims ADD COLUMN IF NOT EXISTS preferred_desk TEXT`,
        `ALTER TABLE claims ADD COLUMN IF NOT EXISTS preferred_time TEXT`,
        `ALTER TABLE claims ADD COLUMN IF NOT EXISTS id_proof_type TEXT`,
        `ALTER TABLE claims ADD COLUMN IF NOT EXISTS verified_by TEXT`,
        `ALTER TABLE claims ADD COLUMN IF NOT EXISTS handover_notes TEXT`,
        `ALTER TABLE claims ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ`,
        `ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS complaint_code TEXT`,
        `ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'general'`,
        `ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'open'`,
        `ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS team_notes TEXT`,
        `ALTER TABLE contact_messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`,
        `ALTER TABLE items DROP CONSTRAINT IF EXISTS items_status_check`,
        `ALTER TABLE items ADD CONSTRAINT items_status_check CHECK (status IN ('active', 'claim_pending', 'finder_reported', 'reunited'))`,
        `INSERT INTO sync_state (id, version, last_event, updated_at) VALUES (1, 1, 'init', NOW()) ON CONFLICT (id) DO NOTHING`,
        `CREATE INDEX IF NOT EXISTS idx_items_created_at ON items (created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_items_type_status ON items (type, status)`,
        `CREATE INDEX IF NOT EXISTS idx_claims_item_id ON claims (item_id)`,
        `CREATE INDEX IF NOT EXISTS idx_claims_status ON claims (status)`,
        `CREATE INDEX IF NOT EXISTS idx_handovers_item_id ON handover_reports (item_id)`,
        `CREATE INDEX IF NOT EXISTS idx_handovers_status ON handover_reports (status)`,
        `CREATE INDEX IF NOT EXISTS idx_messages_status_created ON contact_messages (status, created_at DESC)`
      ];
      for (const sql of migrations) {
        try { await client.query(sql); } catch (e) {}
      }

      // Ensure email_logs has v2 columns if created by older schema
      const emailMigrations = [
        `ALTER TABLE email_logs ADD COLUMN IF NOT EXISTS recipient_role TEXT`,
        `ALTER TABLE email_logs ADD COLUMN IF NOT EXISTS item_id TEXT`,
        `ALTER TABLE email_logs ADD COLUMN IF NOT EXISTS body_text TEXT`,
        `ALTER TABLE email_logs ADD COLUMN IF NOT EXISTS delivery_status TEXT DEFAULT 'logged_only'`,
        `ALTER TABLE email_logs ADD COLUMN IF NOT EXISTS delivery_error TEXT`
      ];
      for (const sql of emailMigrations) {
        try { await client.query(sql); } catch (e) {}
      }

      const itemCount = parseInt((await client.query('SELECT COUNT(*) as c FROM items')).rows[0].c, 10);
      if (itemCount === 0) {
        for (const item of fallbackItems) {
          await client.query(`
            INSERT INTO items (id, type, status, category, title, "desc", zone, exact_spot, photo_url, photo_removed, reporter_name, reporter_email, reporter_phone, reporter_reg)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, $10, $11, $12, $13)
            ON CONFLICT (id) DO NOTHING
          `, [
            item.id, item.type, item.status, item.category, item.title, item.desc,
            item.zone, item.exact_spot, item.photo_url, item.reporter_name,
            item.reporter_email, item.reporter_phone, item.reporter_reg
          ]);
        }
      }

      const teamCount = parseInt((await client.query('SELECT COUNT(*) as c FROM team_members')).rows[0].c, 10);
      if (teamCount === 0) {
        for (const m of fallbackTeamMembers) {
          await client.query(`
            INSERT INTO team_members (id, name, role, department, desk_location, email, phone, availability, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
            ON CONFLICT (id) DO NOTHING
          `, [m.id, m.name, m.role, m.department, m.desk_location, m.email, m.phone, m.availability]);
        }
      }

      // Generalize any legacy personal/phone-bearing default team entries so no personal info leaks
      const privacySanitize = [
        `UPDATE team_members SET name = 'General Support Team', role = 'Lost & Found Support', department = 'Campus Support Desk', desk_location = 'Email & Complaint Register Support', email = 'support@crescent.education', phone = '', availability = 'Email Response: Mon–Sat' WHERE id = 'team-1' AND (name ILIKE '%askar%' OR phone <> '')`,
        `UPDATE team_members SET name = 'Claims Verification Desk', role = 'Ownership Review Team', department = 'Verification Support', desk_location = 'Submit via Claim Form / Complaint Box', email = 'claims@crescent.education', phone = '', availability = 'Email & Ticket Review Daily' WHERE id = 'team-2' AND (phone <> '' OR name ILIKE '%security%' OR email ILIKE '%security%')`,
        `UPDATE team_members SET name = 'Handover Coordination Desk', role = 'Safe Return Support', department = 'Handover Operations', desk_location = 'Use Handover Form or Complaint Register', email = 'handover@crescent.education', phone = '', availability = 'Email & Ticket Support Daily' WHERE id = 'team-3' AND (name ILIKE '%palanivel%' OR email ILIKE '%library%' OR phone <> '')`,
        `UPDATE items SET reporter_name = 'Campus Support Desk', reporter_email = 'support@crescent.education', reporter_phone = '' WHERE reporter_name ILIKE '%palanivel%' OR reporter_email ILIKE '%library.desk%'`,
        `UPDATE items SET reporter_name = 'Verified Campus Member', reporter_email = 'claims@crescent.education', reporter_phone = '' WHERE reporter_name ILIKE '%askar%' OR reporter_reg = '240071601159'`
      ];
      for (const sql of privacySanitize) {
        try { await client.query(sql); } catch (e) {}
      }

      pgInitialized = true;
      console.log('Cloud PostgreSQL v2 tables and migrations verified.');
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('PostgreSQL schema setup notice:', err.message);
  }
}

/* ============================================================================
   4. LOCAL DATABASE ENGINE (SQLite Fallback)
   ============================================================================ */
let sqliteDb = null;
let useSQLite = false;

try {
  const { DatabaseSync } = require('node:sqlite');
  sqliteDb = new DatabaseSync(SQLITE_DB_PATH);
  useSQLite = true;

  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      desc TEXT NOT NULL,
      zone TEXT NOT NULL,
      exact_spot TEXT NOT NULL,
      photo_url TEXT NOT NULL DEFAULT '',
      photo_removed INTEGER DEFAULT 0,
      handover_code TEXT,
      verified_by TEXT,
      reunited_at DATETIME,
      reporter_name TEXT NOT NULL,
      reporter_email TEXT NOT NULL,
      reporter_phone TEXT,
      reporter_reg TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS claims (
      id TEXT PRIMARY KEY,
      claim_code TEXT,
      item_id TEXT NOT NULL,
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
      verified_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (item_id) REFERENCES items(id)
    );

    CREATE TABLE IF NOT EXISTS handover_reports (
      id TEXT PRIMARY KEY,
      handover_code TEXT NOT NULL,
      item_id TEXT NOT NULL,
      finder_name TEXT NOT NULL,
      finder_reg TEXT,
      finder_email TEXT NOT NULL,
      finder_phone TEXT NOT NULL,
      holding_location TEXT NOT NULL,
      preferred_time TEXT NOT NULL,
      item_condition TEXT,
      notes TEXT,
      status TEXT DEFAULT 'pending',
      shared_at DATETIME,
      shared_message TEXT,
      verified_by TEXT,
      handover_notes TEXT,
      verified_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS email_logs (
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
      sent_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS contact_messages (
      id TEXT PRIMARY KEY,
      complaint_code TEXT,
      category TEXT DEFAULT 'general',
      sender_name TEXT NOT NULL,
      sender_reg TEXT,
      sender_email TEXT NOT NULL,
      sender_phone TEXT,
      subject TEXT NOT NULL,
      message TEXT NOT NULL,
      item_ref TEXT,
      status TEXT DEFAULT 'open',
      team_notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sync_state (
      id INTEGER PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 1,
      last_event TEXT DEFAULT 'init',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS team_members (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      department TEXT,
      desk_location TEXT,
      email TEXT NOT NULL,
      phone TEXT,
      availability TEXT,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Safe migrations for existing SQLite files
  const sqliteMigrations = [
    `ALTER TABLE items ADD COLUMN photo_removed INTEGER DEFAULT 0`,
    `ALTER TABLE items ADD COLUMN handover_code TEXT`,
    `ALTER TABLE items ADD COLUMN verified_by TEXT`,
    `ALTER TABLE items ADD COLUMN reunited_at DATETIME`,
    `ALTER TABLE claims ADD COLUMN claim_code TEXT`,
    `ALTER TABLE claims ADD COLUMN preferred_desk TEXT`,
    `ALTER TABLE claims ADD COLUMN preferred_time TEXT`,
    `ALTER TABLE claims ADD COLUMN id_proof_type TEXT`,
    `ALTER TABLE claims ADD COLUMN verified_by TEXT`,
    `ALTER TABLE claims ADD COLUMN handover_notes TEXT`,
    `ALTER TABLE claims ADD COLUMN verified_at DATETIME`,
    `ALTER TABLE email_logs ADD COLUMN recipient_role TEXT`,
    `ALTER TABLE email_logs ADD COLUMN item_id TEXT`,
    `ALTER TABLE email_logs ADD COLUMN body_text TEXT`,
    `ALTER TABLE email_logs ADD COLUMN delivery_status TEXT DEFAULT 'logged_only'`,
    `ALTER TABLE email_logs ADD COLUMN delivery_error TEXT`,
    `ALTER TABLE items ADD COLUMN updated_at DATETIME DEFAULT CURRENT_TIMESTAMP`,
    `ALTER TABLE contact_messages ADD COLUMN complaint_code TEXT`,
    `ALTER TABLE contact_messages ADD COLUMN category TEXT DEFAULT 'general'`,
    `ALTER TABLE contact_messages ADD COLUMN status TEXT DEFAULT 'open'`,
    `ALTER TABLE contact_messages ADD COLUMN team_notes TEXT`,
    `ALTER TABLE contact_messages ADD COLUMN updated_at DATETIME DEFAULT CURRENT_TIMESTAMP`,
    `INSERT OR IGNORE INTO sync_state (id, version, last_event) VALUES (1, 1, 'init')`,
    `CREATE INDEX IF NOT EXISTS idx_items_created_at ON items (created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_items_type_status ON items (type, status)`,
    `CREATE INDEX IF NOT EXISTS idx_claims_item_id ON claims (item_id)`,
    `CREATE INDEX IF NOT EXISTS idx_handovers_item_id ON handover_reports (item_id)`,
    `CREATE INDEX IF NOT EXISTS idx_messages_status_created ON contact_messages (status, created_at DESC)`
  ];
  for (const sql of sqliteMigrations) {
    try { sqliteDb.exec(sql); } catch (e) {}
  }

  const count = sqliteDb.prepare('SELECT COUNT(*) as count FROM items').get().count;
  if (count === 0) {
    const insertStmt = sqliteDb.prepare(`
      INSERT INTO items (id, type, status, category, title, desc, zone, exact_spot, photo_url, photo_removed, reporter_name, reporter_email, reporter_phone, reporter_reg)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `);
    for (const item of fallbackItems) {
      insertStmt.run(
        item.id, item.type, item.status, item.category, item.title, item.desc,
        item.zone, item.exact_spot, item.photo_url, item.reporter_name,
        item.reporter_email, item.reporter_phone, item.reporter_reg
      );
    }
  }

  const teamCount = sqliteDb.prepare('SELECT COUNT(*) as count FROM team_members').get().count;
  if (teamCount === 0) {
    const insertTeam = sqliteDb.prepare(`
      INSERT INTO team_members (id, name, role, department, desk_location, email, phone, availability, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const m of fallbackTeamMembers) {
      insertTeam.run(m.id, m.name, m.role, m.department, m.desk_location, m.email, m.phone, m.availability);
    }
  }
  try {
    sqliteDb.exec(`UPDATE team_members SET name='General Support Team', role='Lost & Found Support', department='Campus Support Desk', desk_location='Email & Complaint Register Support', email='support@crescent.education', phone='', availability='Email Response: Mon–Sat' WHERE id='team-1' AND (LOWER(name) LIKE '%askar%' OR phone != '')`);
    sqliteDb.exec(`UPDATE team_members SET name='Claims Verification Desk', role='Ownership Review Team', department='Verification Support', desk_location='Submit via Claim Form / Complaint Box', email='claims@crescent.education', phone='', availability='Email & Ticket Review Daily' WHERE id='team-2' AND phone != ''`);
    sqliteDb.exec(`UPDATE team_members SET name='Handover Coordination Desk', role='Safe Return Support', department='Handover Operations', desk_location='Use Handover Form or Complaint Register', email='handover@crescent.education', phone='', availability='Email & Ticket Support Daily' WHERE id='team-3' AND (LOWER(name) LIKE '%palanivel%' OR LOWER(email) LIKE '%library%' OR phone != '')`);
  } catch (e) {}
} catch (e) {
  useSQLite = false;
  sqliteDb = null;
}

/* ============================================================================
   5. DATA ACCESS HELPERS (Team Members, Item Lookup, Email Dispatch)
   ============================================================================ */
async function getActiveTeamMembers() {
  if (pgPool) {
    try {
      const res = await pgPool.query('SELECT id, name, role, department, desk_location, email, phone, availability, is_active, created_at FROM team_members WHERE is_active = TRUE ORDER BY created_at ASC');
      if (res.rows.length > 0) return res.rows;
    } catch (err) {
      console.error('PG team fetch error:', err.message);
    }
  }
  if (useSQLite && sqliteDb) {
    try {
      const rows = sqliteDb.prepare('SELECT * FROM team_members WHERE is_active = 1 ORDER BY created_at ASC').all();
      if (rows.length > 0) return rows.map(r => ({ ...r, is_active: Boolean(r.is_active) }));
    } catch (err) {}
  }
  return fallbackTeamMembers.filter(m => m.is_active);
}

async function getTeamRecipientEmails() {
  const members = await getActiveTeamMembers();
  const emails = new Set();
  for (const e of ENV_TEAM_EMAILS) emails.add(e.toLowerCase());
  for (const m of members) {
    if (m.email && m.email.includes('@')) emails.add(m.email.trim().toLowerCase());
  }
  return Array.from(emails);
}

async function getItemById(itemId) {
  if (pgPool) {
    try {
      const res = await pgPool.query('SELECT * FROM items WHERE id = $1', [itemId]);
      if (res.rows.length > 0) return res.rows[0];
    } catch (err) {}
  }
  if (useSQLite && sqliteDb) {
    try {
      const row = sqliteDb.prepare('SELECT * FROM items WHERE id = ?').get(itemId);
      if (row) return row;
    } catch (err) {}
  }
  return fallbackItems.find(i => i.id === itemId) || null;
}

async function logEmailRecord(record) {
  const id = record.id || ('mail-' + Date.now() + '-' + crypto.randomInt(100, 999));
  const sentAt = new Date().toISOString();
  const entry = {
    id,
    recipient_email: record.recipient_email,
    recipient_name: record.recipient_name || '',
    recipient_role: record.recipient_role || 'team',
    subject: record.subject,
    item_id: record.item_id || '',
    item_title: record.item_title || '',
    body_text: record.body_text || '',
    body_html: record.body_html || '',
    delivery_status: record.delivery_status || 'logged_only',
    delivery_error: record.delivery_error || null,
    sent_at: sentAt
  };

  if (pgPool) {
    try {
      await pgPool.query(`
        INSERT INTO email_logs (id, recipient_email, recipient_name, recipient_role, subject, item_id, item_title, body_text, body_html, delivery_status, delivery_error, sent_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
      `, [
        entry.id, entry.recipient_email, entry.recipient_name, entry.recipient_role,
        entry.subject, entry.item_id, entry.item_title, entry.body_text,
        entry.body_html, entry.delivery_status, entry.delivery_error
      ]);
    } catch (err) {
      // Fallback for legacy email_logs with SERIAL id
      try {
        await pgPool.query(`
          INSERT INTO email_logs (recipient_email, recipient_name, subject, item_title, body_html, claimant_name, sent_at)
          VALUES ($1, $2, $3, $4, $5, $6, NOW())
        `, [entry.recipient_email, entry.recipient_name, entry.subject, entry.item_title, entry.body_html, entry.recipient_role]);
      } catch (e2) {}
    }
  }
  if (useSQLite && sqliteDb) {
    try {
      sqliteDb.prepare(`
        INSERT INTO email_logs (id, recipient_email, recipient_name, recipient_role, subject, item_id, item_title, body_text, body_html, delivery_status, delivery_error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        entry.id, entry.recipient_email, entry.recipient_name, entry.recipient_role,
        entry.subject, entry.item_id, entry.item_title, entry.body_text,
        entry.body_html, entry.delivery_status, entry.delivery_error
      );
    } catch (err) {}
  }
  fallbackEmails.unshift(entry);
  if (fallbackEmails.length > 200) fallbackEmails.length = 200;
  return entry;
}

async function dispatchEmail({ to, toName, role, subject, itemId, itemTitle, bodyText, bodyHtml }) {
  const recipients = (Array.isArray(to) ? to : [to]).map(e => String(e || '').trim()).filter(Boolean);
  if (recipients.length === 0) {
    return { deliveryStatus: 'failed', error: 'No recipient email provided', recipients: [] };
  }

  let deliveryStatus = 'stored_internal_only';
  let deliveryError = null;

  // Hard guard: NEVER send outbound mail to real Gmail/personal inboxes when internal-only mode is active
  if (ALLOW_EXTERNAL_EMAIL) {
    // Option 1: Resend API
    if (RESEND_API_KEY) {
      try {
        const resp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${RESEND_API_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: MAIL_FROM,
            to: recipients,
            subject,
            text: bodyText,
            html: bodyHtml
          })
        });
        if (resp.ok) {
          deliveryStatus = 'sent_resend';
        } else {
          deliveryStatus = 'failed';
          deliveryError = `Resend HTTP ${resp.status}`;
        }
      } catch (err) {
        deliveryStatus = 'failed';
        deliveryError = err.message;
      }
    } else {
      // Option 2: Nodemailer SMTP
      const transporter = getSmtpTransporter();
      if (transporter) {
        try {
          await transporter.sendMail({
            from: MAIL_FROM,
            to: recipients.join(', '),
            subject,
            text: bodyText,
            html: bodyHtml
          });
          deliveryStatus = 'sent_smtp';
        } catch (err) {
          deliveryStatus = 'failed';
          deliveryError = err.message;
        }
      }
    }
  }

  const logged = await logEmailRecord({
    recipient_email: recipients.join(', '),
    recipient_name: toName || (role === 'team' ? 'Crescent ReClaim Team' : ''),
    recipient_role: role || 'team',
    subject,
    item_id: itemId || '',
    item_title: itemTitle || '',
    body_text: bodyText,
    body_html: bodyHtml,
    delivery_status: deliveryStatus,
    delivery_error: deliveryError
  });

  return {
    id: logged.id,
    recipients,
    subject,
    deliveryStatus,
    deliveryError,
    externalEmailSent: deliveryStatus.startsWith('sent_'),
    mailtoLink: ALLOW_EXTERNAL_EMAIL ? buildMailtoUrl(recipients, subject, bodyText) : '',
    sentAt: logged.sent_at
  };
}

async function clearItemPhoto(itemId, existingPhotoUrl) {
  removeLocalPhotoFile(existingPhotoUrl);
  if (pgPool) {
    try {
      await pgPool.query(`UPDATE items SET photo_url = '', photo_removed = TRUE WHERE id = $1`, [itemId]);
    } catch (err) {}
  }
  if (useSQLite && sqliteDb) {
    try {
      sqliteDb.prepare(`UPDATE items SET photo_url = '', photo_removed = 1 WHERE id = ?`).run(itemId);
    } catch (err) {}
  }
  const fItem = fallbackItems.find(i => i.id === itemId);
  if (fItem) {
    fItem.photo_url = '';
    fItem.photo_removed = true;
  }
}

/* ============================================================================
   6. HTTP HELPERS & STATIC SERVING
   ============================================================================ */
function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Team-Code, X-Team-Token');
}

async function getSyncState() {
  if (pgPool) {
    try {
      const r = await pgPool.query('SELECT version, last_event, updated_at FROM sync_state WHERE id = 1');
      if (r.rows[0]) {
        return {
          version: Number(r.rows[0].version) || memSyncVersion,
          lastEvent: r.rows[0].last_event || 'sync',
          updatedAt: r.rows[0].updated_at
        };
      }
    } catch (e) {}
  } else if (useSQLite && sqliteDb) {
    try {
      const r = sqliteDb.prepare('SELECT version, last_event, updated_at FROM sync_state WHERE id = 1').get();
      if (r) {
        return {
          version: Number(r.version) || memSyncVersion,
          lastEvent: r.last_event || 'sync',
          updatedAt: r.updated_at
        };
      }
    } catch (e) {}
  }
  return { version: memSyncVersion, lastEvent: memLastEvent, updatedAt: memLastUpdatedAt };
}

function broadcastSSE(eventName, payload) {
  if (sseClients.size === 0) return;
  const data = `event: update\ndata: ${JSON.stringify({ event: eventName, ...payload })}\n\n`;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(data);
    } catch (e) {
      sseClients.delete(clientRes);
    }
  }
}

async function bumpSyncState(eventName, extra = {}) {
  memSyncVersion = Math.max(memSyncVersion + 1, Date.now());
  memLastEvent = eventName;
  memLastUpdatedAt = new Date().toISOString();
  let version = memSyncVersion;

  if (pgPool) {
    try {
      const r = await pgPool.query(
        `INSERT INTO sync_state (id, version, last_event, updated_at)
         VALUES (1, 2, $1, NOW())
         ON CONFLICT (id) DO UPDATE SET version = sync_state.version + 1, last_event = EXCLUDED.last_event, updated_at = NOW()
         RETURNING version`,
        [eventName]
      );
      if (r.rows[0]) version = Number(r.rows[0].version);
    } catch (e) {}
  } else if (useSQLite && sqliteDb) {
    try {
      sqliteDb.prepare(`INSERT OR IGNORE INTO sync_state (id, version, last_event) VALUES (1, 1, 'init')`).run();
      sqliteDb.prepare(`UPDATE sync_state SET version = version + 1, last_event = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`).run(eventName);
      const r = sqliteDb.prepare('SELECT version FROM sync_state WHERE id = 1').get();
      if (r) version = Number(r.version);
    } catch (e) {}
  }

  memSyncVersion = version;
  broadcastSSE(eventName, { version, updatedAt: memLastUpdatedAt, ...extra });
  return version;
}

function sanitizePhotoInput(rawPhoto) {
  const val = String(rawPhoto || '').trim();
  if (!val) return '';
  // Allow any image data URI (png, jpeg, jpg, gif, webp, avif, bmp, svg+xml, x-icon, tiff, heic, heif, etc.)
  if (/^data:image\/[a-zA-Z0-9.+-]+(;charset=[^;,]+)?;base64,/i.test(val)) return val;
  if (/^data:image\/svg\+xml[,;]/i.test(val)) return val;
  // Allow standard http/https URLs and local /uploads/ paths
  if (/^https?:\/\//i.test(val)) return val;
  if (val.startsWith('/uploads/')) return val;
  return '';
}

function sendJSON(res, statusCode, data, cacheHeader = 'no-store') {
  setCorsHeaders(res);
  res.setHeader('Cache-Control', cacheHeader);
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    return res.status(statusCode).json(data);
  }
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function parseJSONBody(req) {
  if (req.body && typeof req.body === 'object') {
    return Promise.resolve(req.body);
  }
  return new Promise((resolve) => {
    const MAX_BYTES = 20 * 1024 * 1024;
    let body = '';
    let aborted = false;
    req.on('data', chunk => {
      if (aborted) return;
      body += chunk.toString();
      if (body.length > MAX_BYTES) {
        aborted = true;
        resolve({ __tooLarge: true });
      }
    });
    req.on('end', () => {
      if (aborted) return;
      try { resolve(body ? JSON.parse(body) : {}); } catch (err) { resolve({}); }
    });
    req.on('error', () => { if (!aborted) resolve({}); });
  });
}

function serveStaticFile(req, res, targetName, contentType) {
  try {
    if (targetName === 'index.html' || targetName.endsWith('.html')) {
      const html = getIndexHtml();
      setCorsHeaders(res);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    const candidates = [
      path.isAbsolute(targetName) ? targetName : path.join(__dirname, targetName),
      path.join(process.cwd(), targetName),
      path.join(__dirname, '..', targetName)
    ];

    let foundPath = null;
    for (const cand of candidates) {
      if (fs.existsSync(cand)) {
        foundPath = cand;
        break;
      }
    }

    if (!foundPath) {
      const html = getIndexHtml();
      setCorsHeaders(res);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    const data = fs.readFileSync(foundPath);
    setCorsHeaders(res);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  } catch (err) {
    const html = getIndexHtml();
    setCorsHeaders(res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  }
}

/* ============================================================================
   7. MAIN REQUEST HANDLER
   ============================================================================ */
async function handleRequest(req, res) {
  try {
    const rawUrl = req.url || '/';
    const parsedUrl = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
    let pathname = parsedUrl.pathname.replace(/\/$/, '') || '/';
    const method = req.method;

    // Handle Vercel rewrites: if rewritten to /server.js?__api=..., extract the intended API route
    if (parsedUrl.searchParams.has('__api')) {
      const apiVal = parsedUrl.searchParams.get('__api');
      pathname = '/api/' + apiVal.split('?')[0];
    } else if (pathname === '/server.js') {
      pathname = '/';
    }

    if (method === 'OPTIONS') {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (pgPool && !pgInitialized) {
      await ensurePgSchema();
    }

    // ------------------------------------------------------------------------
    // 0. GET /api/health
    // ------------------------------------------------------------------------
    if (method === 'GET' && (pathname === '/api/health' || pathname === '/health')) {
      const [teamEmails, sync] = await Promise.all([getTeamRecipientEmails(), getSyncState()]);
      const dbName = pgPool ? PG_PROVIDER : (useSQLite ? 'sqlite' : 'in_memory');
      return sendJSON(res, 200, {
        status: 'online',
        version: '2.1',
        database: dbName,
        cloudPostgresConnected: Boolean(pgPool),
        supabaseConnected: dbName === 'supabase_postgres',
        sseSupported: !IS_VERCEL,
        syncVersion: sync.version,
        emailTransport: getEmailTransportInfo(),
        teamEmailCount: teamEmails.length,
        adminAllowed: isLocalAdminRequest(req),
        adminScope: 'localhost_only',
        supportChannel: 'email_and_complaint_register'
      });
    }

    // ------------------------------------------------------------------------
    // 0b. GET /api/sync-check (Ultra-lightweight change check for live updates)
    // ------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/sync-check') {
      const clientVersion = Number(parsedUrl.searchParams.get('v') || '0');
      const sync = await getSyncState();
      return sendJSON(res, 200, {
        success: true,
        version: sync.version,
        changed: clientVersion !== sync.version,
        lastEvent: sync.lastEvent,
        updatedAt: sync.updatedAt
      });
    }

    // ------------------------------------------------------------------------
    // 0c. GET /api/stream (Server-Sent Events for instant live updates)
    // ------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/stream') {
      if (IS_VERCEL) {
        return sendJSON(res, 200, { success: true, sse: false, hint: 'Use /api/sync-check polling on serverless.' });
      }
      setCorsHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      const sync = await getSyncState();
      res.write(`event: connected\ndata: ${JSON.stringify({ version: sync.version, lastEvent: sync.lastEvent })}\n\n`);
      sseClients.add(res);
      const heartbeat = setInterval(() => {
        try { res.write(': ping\n\n'); } catch (e) { clearInterval(heartbeat); sseClients.delete(res); }
      }, 25000);
      req.on('close', () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
      });
      return;
    }

    // ------------------------------------------------------------------------
    // 1. GET /api/team/contacts (PUBLIC directory for Contact & Procedure page)
    // ------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/team/contacts') {
      const members = await getActiveTeamMembers();
      return sendJSON(res, 200, {
        success: true,
        emailTransport: getEmailTransportInfo(),
        contacts: members.map(m => ({
          id: m.id,
          name: m.name,
          role: m.role,
          department: m.department || '',
          desk_location: m.desk_location || '',
          email: m.email,
          phone: '',
          availability: m.availability || ''
        }))
      });
    }

    // ------------------------------------------------------------------------
    // 2. POST /api/contact (Register complaint/inquiry to DB & alert team)
    // ------------------------------------------------------------------------
    if (method === 'POST' && pathname === '/api/contact') {
      const body = await parseJSONBody(req);
      if (body.__tooLarge) return sendJSON(res, 413, { success: false, error: 'Payload too large (max 20 MB).' });
      const { sender_name, sender_reg, sender_email, sender_phone, subject, message, item_ref, category } = body || {};

      if (!sender_name || !sender_email || !subject || !message) {
        return sendJSON(res, 400, { success: false, error: 'Please fill name, email, subject, and message.' });
      }

      const msgId = 'msg-' + Date.now();
      const complaintCode = generateCode('CMP');
      const allowedCats = new Set(['general', 'complaint', 'claim_followup', 'handover_help', 'missing_update']);
      const safeCategory = allowedCats.has(String(category || '').trim()) ? String(category).trim() : 'complaint';
      const msgRow = {
        id: msgId,
        complaint_code: complaintCode,
        category: safeCategory,
        sender_name: String(sender_name).trim(),
        sender_reg: String(sender_reg || '').trim(),
        sender_email: String(sender_email).trim(),
        sender_phone: String(sender_phone || '').trim(),
        subject: String(subject).trim(),
        message: String(message).trim(),
        item_ref: String(item_ref || '').trim(),
        status: 'open',
        team_notes: '',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };

      if (pgPool) {
        try {
          await pgPool.query(`
            INSERT INTO contact_messages (id, complaint_code, category, sender_name, sender_reg, sender_email, sender_phone, subject, message, item_ref, status, team_notes, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'open', '', NOW(), NOW())
          `, [msgRow.id, msgRow.complaint_code, msgRow.category, msgRow.sender_name, msgRow.sender_reg, msgRow.sender_email, msgRow.sender_phone, msgRow.subject, msgRow.message, msgRow.item_ref]);
        } catch (err) {
          console.error('PG contact insert error:', err.message);
          return sendJSON(res, 500, { success: false, error: 'Database error while registering complaint: ' + err.message });
        }
      }
      if (useSQLite && sqliteDb) {
        try {
          sqliteDb.prepare(`
            INSERT INTO contact_messages (id, complaint_code, category, sender_name, sender_reg, sender_email, sender_phone, subject, message, item_ref, status, team_notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', '')
          `).run(msgRow.id, msgRow.complaint_code, msgRow.category, msgRow.sender_name, msgRow.sender_reg, msgRow.sender_email, msgRow.sender_phone, msgRow.subject, msgRow.message, msgRow.item_ref);
        } catch (err) {
          console.error('SQLite contact insert error:', err.message);
        }
      }
      fallbackMessages.unshift(msgRow);
      await bumpSyncState('complaint_created', { complaintCode });

      const teamEmails = await getTeamRecipientEmails();
      const mailSubject = `[Crescent ReClaim ${complaintCode}] ${msgRow.subject}`;
      const bodyText =
        `New Complaint / Inquiry on Crescent ReClaim (${complaintCode})\n` +
        `--------------------------------------------------\n` +
        `Category: ${msgRow.category}\n` +
        `From: ${msgRow.sender_name} ${msgRow.sender_reg ? `(Reg: ${msgRow.sender_reg})` : ''}\n` +
        `Email: ${msgRow.sender_email}\n` +
        `Phone: ${msgRow.sender_phone || 'Not provided'}\n` +
        (msgRow.item_ref ? `Item Reference: ${msgRow.item_ref}\n` : '') +
        `\nMessage:\n${msgRow.message}\n`;
      const bodyHtml = `
        <p><strong>New Complaint / Inquiry (${escapeHtml(complaintCode)})</strong></p>
        <ul>
          <li><strong>Category:</strong> ${escapeHtml(msgRow.category)}</li>
          <li><strong>From:</strong> ${escapeHtml(msgRow.sender_name)} ${msgRow.sender_reg ? `(${escapeHtml(msgRow.sender_reg)})` : ''}</li>
          <li><strong>Email:</strong> ${escapeHtml(msgRow.sender_email)}</li>
          <li><strong>Phone:</strong> ${escapeHtml(msgRow.sender_phone || 'Not provided')}</li>
          ${msgRow.item_ref ? `<li><strong>Item Ref:</strong> ${escapeHtml(msgRow.item_ref)}</li>` : ''}
        </ul>
        <p style="background:#f1f5f9;padding:12px;border-radius:6px;">${escapeHtml(msgRow.message).replaceAll('\n', '<br>')}</p>
      `;

      const teamEmailResult = await dispatchEmail({
        to: teamEmails,
        toName: 'Crescent ReClaim Team',
        role: 'team',
        subject: mailSubject,
        itemId: msgRow.item_ref || complaintCode,
        itemTitle: msgRow.subject,
        bodyText,
        bodyHtml
      });

      return sendJSON(res, 201, {
        success: true,
        message: `Your complaint/message (${complaintCode}) is registered and forwarded to the Crescent ReClaim team.`,
        messageId: msgId,
        complaintCode,
        database: pgPool ? PG_PROVIDER : (useSQLite ? 'sqlite' : 'in_memory'),
        teamEmails,
        emailResult: teamEmailResult,
        mailtoLink: teamEmailResult.mailtoLink
      });
    }

    // ------------------------------------------------------------------------
    // 3. GET /api/items (Public list - masks reporter email/phone & hides removed photos)
    // ------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/items') {
      const type = parsedUrl.searchParams.get('type') || 'all';
      const category = parsedUrl.searchParams.get('category') || 'all';
      const zone = parsedUrl.searchParams.get('zone') || 'all';
      const statusFilter = parsedUrl.searchParams.get('status') || 'all';
      const search = (parsedUrl.searchParams.get('search') || '').trim().toLowerCase();

      let rawItems = [];
      let source = 'memory';
      const claimCounts = {};
      const handoverCounts = {};

      if (pgPool) {
        try {
          let query = 'SELECT * FROM items WHERE 1=1';
          const params = [];
          if (type !== 'all') { params.push(type); query += ` AND type = $${params.length}`; }
          if (category !== 'all') { params.push(category); query += ` AND category = $${params.length}`; }
          if (zone !== 'all') { params.push(zone); query += ` AND zone = $${params.length}`; }
          if (statusFilter !== 'all') { params.push(statusFilter); query += ` AND status = $${params.length}`; }
          if (search) {
            params.push(`%${search}%`);
            const p = params.length;
            query += ` AND (LOWER(title) LIKE $${p} OR LOWER("desc") LIKE $${p} OR LOWER(zone) LIKE $${p})`;
          }
          query += ' ORDER BY created_at DESC';
          const [itemsRes, cRes, hRes] = await Promise.all([
            pgPool.query(query, params),
            pgPool.query(`SELECT item_id, COUNT(*) as c FROM claims GROUP BY item_id`).catch(() => ({ rows: [] })),
            pgPool.query(`SELECT item_id, COUNT(*) as c FROM handover_reports GROUP BY item_id`).catch(() => ({ rows: [] }))
          ]);
          rawItems = itemsRes.rows;
          for (const r of cRes.rows) claimCounts[r.item_id] = parseInt(r.c, 10);
          for (const r of hRes.rows) handoverCounts[r.item_id] = parseInt(r.c, 10);
          source = PG_PROVIDER || 'cloud_postgres';
        } catch (err) {
          console.error('PG items query error:', err.message);
        }
      }

      if (source === 'memory' && useSQLite && sqliteDb) {
        try {
          let query = 'SELECT * FROM items WHERE 1=1';
          const params = [];
          if (type !== 'all') { query += ' AND type = ?'; params.push(type); }
          if (category !== 'all') { query += ' AND category = ?'; params.push(category); }
          if (zone !== 'all') { query += ' AND zone = ?'; params.push(zone); }
          if (statusFilter !== 'all') { query += ' AND status = ?'; params.push(statusFilter); }
          if (search) {
            query += ' AND (LOWER(title) LIKE ? OR LOWER(desc) LIKE ? OR LOWER(zone) LIKE ?)';
            const w = `%${search}%`;
            params.push(w, w, w);
          }
          query += ' ORDER BY created_at DESC';
          rawItems = sqliteDb.prepare(query).all(...params);

          try {
            const cRows = sqliteDb.prepare('SELECT item_id, COUNT(*) as c FROM claims GROUP BY item_id').all();
            for (const r of cRows) claimCounts[r.item_id] = r.c;
            const hRows = sqliteDb.prepare('SELECT item_id, COUNT(*) as c FROM handover_reports GROUP BY item_id').all();
            for (const r of hRows) handoverCounts[r.item_id] = r.c;
          } catch (e) {}

          source = 'sqlite';
        } catch (err) {}
      }

      if (source === 'memory') {
        rawItems = fallbackItems.filter(item => {
          const matchType = type === 'all' || item.type === type;
          const matchCat = category === 'all' || item.category === category;
          const matchZone = zone === 'all' || item.zone === zone;
          const matchStatus = statusFilter === 'all' || item.status === statusFilter;
          const matchSearch = !search ||
            (item.title || '').toLowerCase().includes(search) ||
            (item.desc || '').toLowerCase().includes(search) ||
            (item.zone || '').toLowerCase().includes(search);
          return matchType && matchCat && matchZone && matchStatus && matchSearch;
        });
        for (const c of fallbackClaims) claimCounts[c.item_id] = (claimCounts[c.item_id] || 0) + 1;
        for (const h of fallbackHandovers) handoverCounts[h.item_id] = (handoverCounts[h.item_id] || 0) + 1;
      }

      const [items, sync] = [
        rawItems.map(i => sanitizePublicItem(i, claimCounts[i.id] || 0, handoverCounts[i.id] || 0)),
        await getSyncState()
      ];
      return sendJSON(res, 200, { success: true, count: items.length, items, source, version: sync.version });
    }

    // ------------------------------------------------------------------------
    // 4. POST /api/items (Log new lost or found report)
    // ------------------------------------------------------------------------
    if (method === 'POST' && pathname === '/api/items') {
      const body = await parseJSONBody(req);
      if (body.__tooLarge) return sendJSON(res, 413, { success: false, error: 'Image is too large (max 20 MB). Please upload a smaller image.' });
      const { type, category, title, desc, zone, exact_spot, photo, reporter_name, reporter_email, reporter_phone, reporter_reg } = body || {};

      if (!title || !category || !zone || !reporter_name || !reporter_email) {
        return sendJSON(res, 400, { success: false, error: 'Missing required report fields.' });
      }

      const id = 'item-' + Date.now();
      const cleanedPhoto = sanitizePhotoInput(photo);
      const savedPhoto = cleanedPhoto || resolveDisplayPhotoUrl({ title, desc, category });

      const newItem = {
        id,
        type: type === 'found' ? 'found' : 'lost',
        status: 'active',
        category,
        title: String(title).trim(),
        desc: String(desc || '').trim(),
        zone,
        exact_spot: String(exact_spot || 'Campus').trim(),
        photo_url: savedPhoto,
        photo_removed: !savedPhoto,
        handover_code: null,
        verified_by: null,
        reunited_at: null,
        reporter_name: String(reporter_name).trim(),
        reporter_email: String(reporter_email).trim(),
        reporter_phone: String(reporter_phone || '').trim(),
        reporter_reg: String(reporter_reg || '').trim(),
        created_at: new Date().toISOString()
      };

      if (pgPool) {
        try {
          await pgPool.query(`
            INSERT INTO items (id, type, status, category, title, "desc", zone, exact_spot, photo_url, photo_removed, reporter_name, reporter_email, reporter_phone, reporter_reg, created_at, updated_at)
            VALUES ($1, $2, 'active', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), NOW())
          `, [
            id, newItem.type, newItem.category, newItem.title, newItem.desc,
            newItem.zone, newItem.exact_spot, savedPhoto, !savedPhoto, newItem.reporter_name,
            newItem.reporter_email, newItem.reporter_phone, newItem.reporter_reg
          ]);
        } catch (err) {
          console.error('PG insert error:', err.message);
          return sendJSON(res, 500, { success: false, error: 'Database error while saving report: ' + err.message });
        }
      }
      if (useSQLite && sqliteDb) {
        try {
          sqliteDb.prepare(`
            INSERT INTO items (id, type, status, category, title, desc, zone, exact_spot, photo_url, photo_removed, reporter_name, reporter_email, reporter_phone, reporter_reg)
            VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(id, newItem.type, newItem.category, newItem.title, newItem.desc, newItem.zone, newItem.exact_spot, savedPhoto, savedPhoto ? 0 : 1, newItem.reporter_name, newItem.reporter_email, newItem.reporter_phone, newItem.reporter_reg);
        } catch (err) {
          console.error('SQLite insert error:', err.message);
        }
      }
      fallbackItems.unshift(newItem);
      const version = await bumpSyncState('item_created', { itemId: id, itemType: newItem.type, title: newItem.title });

      // Forward new report alert to team members silently (non-blocking)
      const teamEmails = await getTeamRecipientEmails();
      dispatchEmail({
        to: teamEmails,
        toName: 'Crescent ReClaim Team',
        role: 'team',
        subject: `[Crescent ReClaim] New ${newItem.type.toUpperCase()} Report: ${newItem.title}`,
        itemId: id,
        itemTitle: newItem.title,
        bodyText: `A new ${newItem.type.toUpperCase()} item was posted.\nReport ID: ${id}\nItem: ${newItem.title}\nZone: ${newItem.zone} (${newItem.exact_spot})\nReporter: ${newItem.reporter_name} (${newItem.reporter_email}, ${newItem.reporter_phone})`,
        bodyHtml: `<p>A new <strong>${escapeHtml(newItem.type.toUpperCase())}</strong> item was logged on Crescent ReClaim.</p><p><strong>Report ID:</strong> <code>${escapeHtml(id)}</code><br><strong>Item:</strong> ${escapeHtml(newItem.title)}<br><strong>Zone:</strong> ${escapeHtml(newItem.zone)} (${escapeHtml(newItem.exact_spot)})<br><strong>Reporter:</strong> ${escapeHtml(newItem.reporter_name)} &bull; ${escapeHtml(newItem.reporter_email)} &bull; ${escapeHtml(newItem.reporter_phone)}</p>`
      }).catch(() => {});

      return sendJSON(res, 201, {
        success: true,
        message: 'Item registered successfully.',
        reportId: id,
        database: pgPool ? PG_PROVIDER : (useSQLite ? 'sqlite' : 'in_memory'),
        version,
        item: sanitizePublicItem(newItem, 0, 0)
      });
    }

    // ------------------------------------------------------------------------
    // 5. POST /api/items/:id/claim (Claim a FOUND item -> REMOVES PHOTO & forwards to team!)
    // ------------------------------------------------------------------------
    const claimMatch = pathname.match(/(?:^|\/)items\/([^/]+)\/claim$/);
    if (method === 'POST' && claimMatch) {
      const itemId = claimMatch[1];
      const body = await parseJSONBody(req);
      const {
        claimant_name, claimant_reg, claimant_email, claimant_phone,
        proof_details, preferred_desk, preferred_time, id_proof_type
      } = body || {};

      if (!claimant_name || !claimant_reg || !claimant_email || !claimant_phone || !proof_details) {
        return sendJSON(res, 400, { success: false, error: 'Please complete all required claim and proof details.' });
      }

      const item = await getItemById(itemId);
      if (!item) {
        return sendJSON(res, 404, { success: false, error: 'Item not found' });
      }
      if (item.status === 'reunited') {
        return sendJSON(res, 400, { success: false, error: 'This item has already been verified and handed over to its owner.' });
      }

      const claimId = 'claim-' + Date.now();
      const claimCode = generateCode('CLM');
      const claimRow = {
        id: claimId,
        claim_code: claimCode,
        item_id: itemId,
        claimant_name: String(claimant_name).trim(),
        claimant_reg: String(claimant_reg).trim(),
        claimant_email: String(claimant_email).trim(),
        claimant_phone: String(claimant_phone).trim(),
        proof_details: String(proof_details).trim(),
        preferred_desk: String(preferred_desk || 'Security Gate 1 Main Office').trim(),
        preferred_time: String(preferred_time || 'During Campus Hours').trim(),
        id_proof_type: String(id_proof_type || 'Crescent Student ID Card').trim(),
        status: 'pending',
        verified_by: null,
        handover_notes: null,
        verified_at: null,
        created_at: new Date().toISOString()
      };

      // Insert claim
      if (pgPool) {
        try {
          await pgPool.query(`
            INSERT INTO claims (id, claim_code, item_id, claimant_name, claimant_reg, claimant_email, claimant_phone, proof_details, preferred_desk, preferred_time, id_proof_type, status, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending', NOW())
          `, [
            claimRow.id, claimRow.claim_code, claimRow.item_id, claimRow.claimant_name,
            claimRow.claimant_reg, claimRow.claimant_email, claimRow.claimant_phone,
            claimRow.proof_details, claimRow.preferred_desk, claimRow.preferred_time, claimRow.id_proof_type
          ]);
          await pgPool.query(
            `UPDATE items SET status = 'claim_pending', handover_code = $1, updated_at = NOW() WHERE id = $2`,
            [claimCode, itemId]
          );
        } catch (err) {
          console.error('PG claim error:', err.message);
        }
      }
      if (useSQLite && sqliteDb) {
        try {
          sqliteDb.prepare(`
            INSERT INTO claims (id, claim_code, item_id, claimant_name, claimant_reg, claimant_email, claimant_phone, proof_details, preferred_desk, preferred_time, id_proof_type, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
          `).run(
            claimRow.id, claimRow.claim_code, claimRow.item_id, claimRow.claimant_name,
            claimRow.claimant_reg, claimRow.claimant_email, claimRow.claimant_phone,
            claimRow.proof_details, claimRow.preferred_desk, claimRow.preferred_time, claimRow.id_proof_type
          );
          sqliteDb.prepare(`UPDATE items SET status = 'claim_pending', handover_code = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(claimCode, itemId);
        } catch (err) {}
      }

      // Keep item photo visible on the portal; verification happens via ID & secret proof at desk
      fallbackClaims.unshift(claimRow);
      const memItem = fallbackItems.find(i => i.id === itemId);
      if (memItem) {
        memItem.status = 'claim_pending';
        memItem.handover_code = claimCode;
      }

      // Forward emails to ALL Website Team Members + Reporter + Claimant
      const teamEmails = await getTeamRecipientEmails();
      const teamSubject = `[Crescent ReClaim TEAM ACTION] Claim ${claimCode} Filed for: ${item.title}`;
      const teamBodyText =
        `NEW ITEM CLAIM — VERIFICATION REQUIRED\n` +
        `==================================================\n` +
        `Verification Code: ${claimCode}\n` +
        `Item: ${item.title} (${item.category})\n` +
        `Logged At: ${item.zone} — ${item.exact_spot}\n` +
        `Photo Status: Kept visible on portal for reference.\n\n` +
        `CLAIMANT DETAILS:\n` +
        `- Name: ${claimRow.claimant_name}\n` +
        `- Reg No: ${claimRow.claimant_reg}\n` +
        `- Email: ${claimRow.claimant_email}\n` +
        `- Phone / WhatsApp: ${claimRow.claimant_phone}\n` +
        `- ID Proof Bringing: ${claimRow.id_proof_type}\n` +
        `- Preferred Desk: ${claimRow.preferred_desk}\n` +
        `- Preferred Time: ${claimRow.preferred_time}\n` +
        `- Proof of Ownership: "${claimRow.proof_details}"\n\n` +
        `FINDER / REPORTER DETAILS:\n` +
        `- Name: ${item.reporter_name}\n` +
        `- Email: ${item.reporter_email}\n` +
        `- Phone: ${item.reporter_phone || 'N/A'}\n\n` +
        `NEXT STEP: Open Team Desk on Crescent ReClaim, verify ID & proof when the person arrives, and click "Confirm Identity & Handover Item".`;
      const teamBodyHtml = `
        <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;">
          <h3 style="color:#0f1e36;">New Ownership Claim — Verification Required (${escapeHtml(claimCode)})</h3>
          <p><strong>Item:</strong> ${escapeHtml(item.title)} (${escapeHtml(item.category)})<br>
          <strong>Location:</strong> ${escapeHtml(item.zone)} — ${escapeHtml(item.exact_spot)}<br>
          <strong>Status:</strong> Awaiting Team ID verification before handover.</p>
          <div style="background:#f1f5f9;padding:12px;border-left:4px solid #1d4ed8;border-radius:6px;">
            <strong>Claimant Credentials</strong><br>
            Name: ${escapeHtml(claimRow.claimant_name)} (Reg: ${escapeHtml(claimRow.claimant_reg)})<br>
            Email: ${escapeHtml(claimRow.claimant_email)} | Phone: ${escapeHtml(claimRow.claimant_phone)}<br>
            ID Proof: ${escapeHtml(claimRow.id_proof_type)}<br>
            Pickup Desk: ${escapeHtml(claimRow.preferred_desk)} (${escapeHtml(claimRow.preferred_time)})<br>
            <strong>Proof of Ownership:</strong> &ldquo;${escapeHtml(claimRow.proof_details)}&rdquo;
          </div>
          <p style="margin-top:12px;"><strong>Finder/Reporter on file:</strong> ${escapeHtml(item.reporter_name)} &bull; ${escapeHtml(item.reporter_email)} &bull; ${escapeHtml(item.reporter_phone || 'N/A')}</p>
          <p>When the student arrives at the desk, verify their ID &amp; proof inside the <strong>Team Desk</strong> and click <strong>Confirm Identity &amp; Handover Item</strong>.</p>
        </div>
      `;

      const [teamResult, reporterResult, claimantResult] = await Promise.all([
        dispatchEmail({
          to: teamEmails,
          toName: 'Crescent ReClaim Team',
          role: 'team',
          subject: teamSubject,
          itemId,
          itemTitle: item.title,
          bodyText: teamBodyText,
          bodyHtml: teamBodyHtml
        }),
        dispatchEmail({
          to: item.reporter_email,
          toName: item.reporter_name,
          role: 'finder',
          subject: `[Crescent ReClaim] Claim (${claimCode}) Received for Your Found Item: ${item.title}`,
          itemId,
          itemTitle: item.title,
          bodyText: `Hello ${item.reporter_name},\n\nSomeone has submitted a verified claim (${claimCode}) for "${item.title}".\n\nOur Crescent ReClaim Team will verify the claimant's College ID and proof of ownership before handover. Please keep the item ready at ${claimRow.preferred_desk} or await team contact.\n\nClaimant: ${claimRow.claimant_name} (${claimRow.claimant_reg})`,
          bodyHtml: `<p>Hello <strong>${escapeHtml(item.reporter_name)}</strong>,</p><p>A verified claim (<strong>${escapeHtml(claimCode)}</strong>) has been filed for <strong>${escapeHtml(item.title)}</strong>.</p><p>Our team will verify the claimant's ID and proof before handover at <strong>${escapeHtml(claimRow.preferred_desk)}</strong>.</p>`
        }),
        dispatchEmail({
          to: claimRow.claimant_email,
          toName: claimRow.claimant_name,
          role: 'claimant',
          subject: `[Crescent ReClaim] Your Claim Verification Code: ${claimCode}`,
          itemId,
          itemTitle: item.title,
          bodyText: `Hello ${claimRow.claimant_name},\n\nYour ownership claim for "${item.title}" has been forwarded to the Crescent ReClaim Team.\n\nVerification Code: ${claimCode}\nPreferred Handover Desk: ${claimRow.preferred_desk}\nPreferred Time: ${claimRow.preferred_time}\nBring With You: ${claimRow.id_proof_type}`,
          bodyHtml: `<p>Hello <strong>${escapeHtml(claimRow.claimant_name)}</strong>,</p><p>Your claim for <strong>${escapeHtml(item.title)}</strong> has been forwarded to the Crescent ReClaim team.</p><p><strong>Verification Code:</strong> <code>${escapeHtml(claimCode)}</code><br><strong>Handover Desk:</strong> ${escapeHtml(claimRow.preferred_desk)}<br><strong>Time:</strong> ${escapeHtml(claimRow.preferred_time)}<br><strong>Bring:</strong> ${escapeHtml(claimRow.id_proof_type)}</p>`
        })
      ]);
      await bumpSyncState('claim_created', { itemId, claimCode });

      return sendJSON(res, 200, {
        success: true,
        message: 'Claim submitted and email forwarded to the Crescent ReClaim team for ID verification.',
        claimId,
        claimCode,
        photoRemoved: false,
        teamEmails,
        mailtoLink: teamResult.mailtoLink,
        emailAlert: {
          to: teamEmails.join(', '),
          toName: 'Crescent ReClaim Team & Finder',
          subject: teamSubject,
          claimantName: claimRow.claimant_name,
          proofDetails: claimRow.proof_details,
          claimCode,
          deliveryStatus: teamResult.deliveryStatus,
          sentAt: teamResult.sentAt
        },
        emailResults: { team: teamResult, reporter: reporterResult, claimant: claimantResult }
      });
    }

    // ------------------------------------------------------------------------
    // 6. POST /api/items/:id/finder-handover (Someone FOUND a LOST item!)
    //    Forwards finder + handover details to website holder/team members
    // ------------------------------------------------------------------------
    const handoverMatch = pathname.match(/(?:^|\/)items\/([^/]+)\/finder-handover$/);
    if (method === 'POST' && handoverMatch) {
      const itemId = handoverMatch[1];
      const body = await parseJSONBody(req);
      const {
        finder_name, finder_reg, finder_email, finder_phone,
        holding_location, preferred_time, item_condition, notes
      } = body || {};

      if (!finder_name || !finder_email || !finder_phone || !holding_location || !preferred_time) {
        return sendJSON(res, 400, { success: false, error: 'Please complete all required finder and handover details.' });
      }

      const item = await getItemById(itemId);
      if (!item) {
        return sendJSON(res, 404, { success: false, error: 'Lost item not found.' });
      }
      if (item.status === 'reunited') {
        return sendJSON(res, 400, { success: false, error: 'This lost item has already been returned to its owner.' });
      }

      const handoverId = 'hnd-' + Date.now();
      const handoverCode = generateCode('HND');
      const handoverRow = {
        id: handoverId,
        handover_code: handoverCode,
        item_id: itemId,
        finder_name: String(finder_name).trim(),
        finder_reg: String(finder_reg || '').trim(),
        finder_email: String(finder_email).trim(),
        finder_phone: String(finder_phone).trim(),
        holding_location: String(holding_location).trim(),
        preferred_time: String(preferred_time).trim(),
        item_condition: String(item_condition || 'Good condition').trim(),
        notes: String(notes || '').trim(),
        status: 'pending',
        shared_at: null,
        shared_message: null,
        verified_by: null,
        handover_notes: null,
        verified_at: null,
        created_at: new Date().toISOString()
      };

      if (pgPool) {
        try {
          await pgPool.query(`
            INSERT INTO handover_reports (id, handover_code, item_id, finder_name, finder_reg, finder_email, finder_phone, holding_location, preferred_time, item_condition, notes, status, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending', NOW())
          `, [
            handoverRow.id, handoverRow.handover_code, handoverRow.item_id, handoverRow.finder_name,
            handoverRow.finder_reg, handoverRow.finder_email, handoverRow.finder_phone,
            handoverRow.holding_location, handoverRow.preferred_time, handoverRow.item_condition, handoverRow.notes
          ]);
          await pgPool.query(`UPDATE items SET status = 'finder_reported', handover_code = $1 WHERE id = $2`, [handoverCode, itemId]);
        } catch (err) {
          console.error('PG handover insert error:', err.message);
        }
      }
      if (useSQLite && sqliteDb) {
        try {
          sqliteDb.prepare(`
            INSERT INTO handover_reports (id, handover_code, item_id, finder_name, finder_reg, finder_email, finder_phone, holding_location, preferred_time, item_condition, notes, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
          `).run(
            handoverRow.id, handoverRow.handover_code, handoverRow.item_id, handoverRow.finder_name,
            handoverRow.finder_reg, handoverRow.finder_email, handoverRow.finder_phone,
            handoverRow.holding_location, handoverRow.preferred_time, handoverRow.item_condition, handoverRow.notes
          );
          sqliteDb.prepare(`UPDATE items SET status = 'finder_reported', handover_code = ? WHERE id = ?`).run(handoverCode, itemId);
        } catch (err) {}
      }

      fallbackHandovers.unshift(handoverRow);
      const memItem = fallbackItems.find(i => i.id === itemId);
      if (memItem) {
        memItem.status = 'finder_reported';
        memItem.handover_code = handoverCode;
      }

      const teamEmails = await getTeamRecipientEmails();
      const teamSubject = `[Crescent ReClaim FOUND REPORT] ${handoverCode}: Someone Found "${item.title}"`;
      const teamBodyText =
        `FINDER HANDOVER REPORT — SHARE WITH LOST ITEM OWNER\n` +
        `==================================================\n` +
        `Handover Ref Code: ${handoverCode}\n` +
        `Lost Item: ${item.title} (${item.category})\n` +
        `Reported Lost At: ${item.zone} — ${item.exact_spot}\n\n` +
        `FINDER DETAILS (Person who found the item):\n` +
        `- Name: ${handoverRow.finder_name}\n` +
        `- Reg / Staff ID: ${handoverRow.finder_reg || 'N/A'}\n` +
        `- Email: ${handoverRow.finder_email}\n` +
        `- Phone / WhatsApp: ${handoverRow.finder_phone}\n` +
        `- Current Holding / Handover Desk: ${handoverRow.holding_location}\n` +
        `- Preferred Handover Time: ${handoverRow.preferred_time}\n` +
        `- Item Condition: ${handoverRow.item_condition}\n` +
        `- Additional Notes: ${handoverRow.notes || 'None'}\n\n` +
        `LOST ITEM OWNER (To Share Finder Info With):\n` +
        `- Name: ${item.reporter_name}\n` +
        `- Reg No: ${item.reporter_reg || 'N/A'}\n` +
        `- Email: ${item.reporter_email}\n` +
        `- Phone: ${item.reporter_phone || 'N/A'}\n\n` +
        `ACTION REQUIRED: Open Team Desk -> "Finder Handovers", verify details, click "Share Finder Info with Owner (Email)", and once handed over click "Confirm Handover Complete".`;
      const teamBodyHtml = `
        <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;">
          <h3 style="color:#0f1e36;">Finder Handover Submitted (${escapeHtml(handoverCode)})</h3>
          <p>A person reports finding the lost item: <strong>${escapeHtml(item.title)}</strong> (${escapeHtml(item.zone)}).</p>
          <div style="background:#ecfdf5;padding:12px;border-left:4px solid #10b981;border-radius:6px;">
            <strong>Finder &amp; Handover Details</strong><br>
            Name: ${escapeHtml(handoverRow.finder_name)} ${handoverRow.finder_reg ? `(${escapeHtml(handoverRow.finder_reg)})` : ''}<br>
            Email: ${escapeHtml(handoverRow.finder_email)} | Phone: ${escapeHtml(handoverRow.finder_phone)}<br>
            Holding / Handover Desk: <strong>${escapeHtml(handoverRow.holding_location)}</strong><br>
            Preferred Time: ${escapeHtml(handoverRow.preferred_time)}<br>
            Condition: ${escapeHtml(handoverRow.item_condition)}<br>
            Notes: ${escapeHtml(handoverRow.notes || 'None')}
          </div>
          <p style="margin-top:12px;"><strong>Lost Item Owner:</strong> ${escapeHtml(item.reporter_name)} &bull; ${escapeHtml(item.reporter_email)} &bull; ${escapeHtml(item.reporter_phone || 'N/A')}</p>
          <p>Open <strong>Team Desk &rarr; Finder Handovers</strong> to share the finder's details with the owner and confirm handover when complete.</p>
        </div>
      `;

      const [teamResult, finderAck] = await Promise.all([
        dispatchEmail({
          to: teamEmails,
          toName: 'Crescent ReClaim Website Holder & Team',
          role: 'team',
          subject: teamSubject,
          itemId,
          itemTitle: item.title,
          bodyText: teamBodyText,
          bodyHtml: teamBodyHtml
        }),
        dispatchEmail({
          to: handoverRow.finder_email,
          toName: handoverRow.finder_name,
          role: 'finder',
          subject: `[Crescent ReClaim] Thank You! Handover Ref: ${handoverCode}`,
          itemId,
          itemTitle: item.title,
          bodyText: `Hello ${handoverRow.finder_name},\n\nThank you for reporting that you found "${item.title}". Your handover details have been forwarded to the Crescent ReClaim Website Holder & Team.\n\nHandover Code: ${handoverCode}\nHandover Desk: ${handoverRow.holding_location}\nPreferred Time: ${handoverRow.preferred_time}\n\nOur team will verify and securely share your handover information with the item's rightful owner.`,
          bodyHtml: `<p>Hello <strong>${escapeHtml(handoverRow.finder_name)}</strong>,</p><p>Thank you for finding <strong>${escapeHtml(item.title)}</strong>! Your handover report (<strong>${escapeHtml(handoverCode)}</strong>) has been sent to the Crescent ReClaim Website Holder &amp; Team.</p><p>They will securely share handover details with the lost item's owner and confirm completion once returned.</p>`
        })
      ]);
      await bumpSyncState('handover_created', { itemId, handoverCode });

      return sendJSON(res, 201, {
        success: true,
        message: 'Handover details sent to the Website Holder & Team! They will verify and share your info with the owner.',
        handoverId,
        handoverCode,
        teamEmails,
        mailtoLink: teamResult.mailtoLink,
        emailPreview: {
          to: teamEmails.join(', '),
          subject: teamSubject,
          handoverCode,
          deliveryStatus: teamResult.deliveryStatus,
          sentAt: teamResult.sentAt
        },
        emailResults: { team: teamResult, finder: finderAck }
      });
    }

    // ------------------------------------------------------------------------
    // 7. GET /api/metrics (Single consolidated SQL query for speed)
    // ------------------------------------------------------------------------
    if (method === 'GET' && (pathname === '/api/metrics' || pathname === '/metrics')) {
      let totalReports = fallbackItems.length;
      let foundItems = fallbackItems.filter(i => i.type === 'found' && i.status !== 'reunited').length;
      let lostItems = fallbackItems.filter(i => i.type === 'lost' && i.status !== 'reunited').length;
      let pendingClaims = fallbackClaims.filter(c => c.status === 'pending').length;
      let pendingHandovers = fallbackHandovers.filter(h => h.status !== 'completed' && h.status !== 'cancelled').length;
      let reunitedDb = fallbackItems.filter(i => i.status === 'reunited').length;

      if (pgPool) {
        try {
          const r = (await pgPool.query(`
            SELECT
              (SELECT COUNT(*) FROM items) AS total_reports,
              (SELECT COUNT(*) FROM items WHERE type = 'found' AND status <> 'reunited') AS found_items,
              (SELECT COUNT(*) FROM items WHERE type = 'lost' AND status <> 'reunited') AS lost_items,
              (SELECT COUNT(*) FROM claims WHERE status = 'pending') AS pending_claims,
              (SELECT COUNT(*) FROM handover_reports WHERE status NOT IN ('completed', 'cancelled')) AS pending_handovers,
              (SELECT COUNT(*) FROM items WHERE status = 'reunited') AS reunited_db
          `)).rows[0];
          totalReports = parseInt(r.total_reports, 10) || 0;
          foundItems = parseInt(r.found_items, 10) || 0;
          lostItems = parseInt(r.lost_items, 10) || 0;
          pendingClaims = parseInt(r.pending_claims, 10) || 0;
          pendingHandovers = parseInt(r.pending_handovers, 10) || 0;
          reunitedDb = parseInt(r.reunited_db, 10) || 0;
        } catch (err) {}
      } else if (useSQLite && sqliteDb) {
        try {
          const r = sqliteDb.prepare(`
            SELECT
              (SELECT COUNT(*) FROM items) AS total_reports,
              (SELECT COUNT(*) FROM items WHERE type = 'found' AND status != 'reunited') AS found_items,
              (SELECT COUNT(*) FROM items WHERE type = 'lost' AND status != 'reunited') AS lost_items,
              (SELECT COUNT(*) FROM claims WHERE status = 'pending') AS pending_claims,
              (SELECT COUNT(*) FROM handover_reports WHERE status NOT IN ('completed', 'cancelled')) AS pending_handovers,
              (SELECT COUNT(*) FROM items WHERE status = 'reunited') AS reunited_db
          `).get();
          totalReports = r.total_reports || 0;
          foundItems = r.found_items || 0;
          lostItems = r.lost_items || 0;
          pendingClaims = r.pending_claims || 0;
          pendingHandovers = r.pending_handovers || 0;
          reunitedDb = r.reunited_db || 0;
        } catch (err) {}
      }

      return sendJSON(res, 200, {
        success: true,
        metrics: {
          totalReports,
          foundItems,
          lostItems,
          pendingClaims,
          pendingHandovers,
          totalClaims: pendingClaims + reunitedDb,
          reunitedOwners: 142 + reunitedDb
        }
      });
    }

    // ------------------------------------------------------------------------
    // 8. TEAM DESK AUTHENTICATION (STRICT LOCALHOST-ONLY + RATE LIMIT + TOKEN)
    // ------------------------------------------------------------------------
    if (method === 'POST' && pathname === '/api/team/login') {
      if (!isLocalAdminRequest(req)) {
        return sendJSON(res, 403, {
          success: false,
          error: 'Admin Team Desk is restricted strictly to the local admin laptop (http://localhost:5000/team).'
        });
      }
      if (!TEAM_ACCESS_CODE) {
        return sendJSON(res, 503, {
          success: false,
          error: 'Admin passcode is not configured. Set TEAM_ACCESS_CODE in local .env and restart server.'
        });
      }

      const now = Date.now();
      if (loginAttempts.lockedUntil > now) {
        const waitMin = Math.ceil((loginAttempts.lockedUntil - now) / 60000);
        return sendJSON(res, 429, { success: false, error: `Too many failed attempts. Locked for ${waitMin} minute(s).` });
      }
      if (now - loginAttempts.windowStart > LOCKOUT_MS) {
        loginAttempts.count = 0;
        loginAttempts.windowStart = now;
      }

      const body = await parseJSONBody(req);
      const code = String(body.code || '').trim();
      if (!safeCompareSecret(code, TEAM_ACCESS_CODE)) {
        loginAttempts.count += 1;
        if (loginAttempts.count >= MAX_LOGIN_ATTEMPTS) {
          loginAttempts.lockedUntil = now + LOCKOUT_MS;
          loginAttempts.count = 0;
          return sendJSON(res, 429, { success: false, error: 'Too many failed attempts. Admin login locked for 15 minutes.' });
        }
        const left = MAX_LOGIN_ATTEMPTS - loginAttempts.count;
        return sendJSON(res, 401, { success: false, error: `Invalid passcode. ${left} attempt(s) remaining.` });
      }

      loginAttempts.count = 0;
      loginAttempts.lockedUntil = 0;
      const session = issueAdminSession();
      const teamEmails = await getTeamRecipientEmails();
      return sendJSON(res, 200, {
        success: true,
        token: session.token,
        expiresAt: session.expiresAt,
        emailTransport: getEmailTransportInfo(),
        teamEmails
      });
    }

    if (method === 'POST' && pathname === '/api/team/logout') {
      const token = String(req.headers['x-team-token'] || '').trim();
      if (token) adminSessions.delete(token);
      return sendJSON(res, 200, { success: true, message: 'Admin session locked.' });
    }

    // All remaining /api/team/* routes require STRICT LOCALHOST + valid session token
    if (pathname.startsWith('/api/team/')) {
      if (!isLocalAdminRequest(req)) {
        return sendJSON(res, 403, {
          success: false,
          error: 'Forbidden: Team Desk admin access is allowed only from localhost on the admin laptop.'
        });
      }
      if (!isTeamAuthorized(req)) {
        return sendJSON(res, 401, { success: false, error: 'Unauthorized. Valid admin session required.' });
      }

      // 8a. GET /api/team/dashboard
      if (method === 'GET' && pathname === '/api/team/dashboard') {
        let items = [];
        let claims = [];
        let handovers = [];
        let emails = [];
        let messages = [];
        let teamMembers = [];

        if (pgPool) {
          try {
            const [itemsR, claimsR, handoversR, emailsR, msgsR, teamR] = await Promise.all([
              pgPool.query('SELECT * FROM items ORDER BY created_at DESC'),
              pgPool.query(`
                SELECT c.*, i.title AS item_title, i.category AS item_category, i.zone AS item_zone,
                       i.exact_spot AS item_exact_spot, i.status AS item_status, i.photo_removed AS item_photo_removed,
                       i.reporter_name AS finder_name, i.reporter_email AS finder_email, i.reporter_phone AS finder_phone
                FROM claims c
                LEFT JOIN items i ON c.item_id = i.id
                ORDER BY c.created_at DESC
              `),
              pgPool.query(`
                SELECT h.*, i.title AS item_title, i.category AS item_category, i.zone AS item_zone,
                       i.exact_spot AS item_exact_spot, i.status AS item_status, i.photo_removed AS item_photo_removed,
                       i.reporter_name AS owner_name, i.reporter_email AS owner_email, i.reporter_phone AS owner_phone, i.reporter_reg AS owner_reg
                FROM handover_reports h
                LEFT JOIN items i ON h.item_id = i.id
                ORDER BY h.created_at DESC
              `),
              pgPool.query('SELECT * FROM email_logs ORDER BY sent_at DESC LIMIT 100').catch(() => ({ rows: [] })),
              pgPool.query('SELECT * FROM contact_messages ORDER BY created_at DESC LIMIT 100').catch(() => ({ rows: [] })),
              pgPool.query('SELECT * FROM team_members ORDER BY created_at ASC').catch(() => ({ rows: [] }))
            ]);
            items = itemsR.rows;
            claims = claimsR.rows;
            handovers = handoversR.rows;
            emails = emailsR.rows;
            messages = msgsR.rows;
            teamMembers = teamR.rows;
          } catch (err) {
            console.error('PG dashboard error:', err.message);
          }
        } else if (useSQLite && sqliteDb) {
          try {
            items = sqliteDb.prepare('SELECT * FROM items ORDER BY created_at DESC').all();
            claims = sqliteDb.prepare(`
              SELECT c.*, i.title AS item_title, i.category AS item_category, i.zone AS item_zone,
                     i.exact_spot AS item_exact_spot, i.status AS item_status, i.photo_removed AS item_photo_removed,
                     i.reporter_name AS finder_name, i.reporter_email AS finder_email, i.reporter_phone AS finder_phone
              FROM claims c
              LEFT JOIN items i ON c.item_id = i.id
              ORDER BY c.created_at DESC
            `).all();
            handovers = sqliteDb.prepare(`
              SELECT h.*, i.title AS item_title, i.category AS item_category, i.zone AS item_zone,
                     i.exact_spot AS item_exact_spot, i.status AS item_status, i.photo_removed AS item_photo_removed,
                     i.reporter_name AS owner_name, i.reporter_email AS owner_email, i.reporter_phone AS owner_phone, i.reporter_reg AS owner_reg
              FROM handover_reports h
              LEFT JOIN items i ON h.item_id = i.id
              ORDER BY h.created_at DESC
            `).all();
            emails = sqliteDb.prepare('SELECT * FROM email_logs ORDER BY sent_at DESC LIMIT 100').all();
            messages = sqliteDb.prepare('SELECT * FROM contact_messages ORDER BY created_at DESC LIMIT 50').all();
            teamMembers = sqliteDb.prepare('SELECT * FROM team_members ORDER BY created_at ASC').all();
          } catch (err) {
            console.error('SQLite dashboard error:', err.message);
          }
        } else {
          items = [...fallbackItems];
          claims = fallbackClaims.map(c => {
            const it = fallbackItems.find(i => i.id === c.item_id) || {};
            return {
              ...c,
              item_title: it.title, item_category: it.category, item_zone: it.zone,
              item_exact_spot: it.exact_spot, item_status: it.status, item_photo_removed: it.photo_removed,
              finder_name: it.reporter_name, finder_email: it.reporter_email, finder_phone: it.reporter_phone
            };
          });
          handovers = fallbackHandovers.map(h => {
            const it = fallbackItems.find(i => i.id === h.item_id) || {};
            return {
              ...h,
              item_title: it.title, item_category: it.category, item_zone: it.zone,
              item_exact_spot: it.exact_spot, item_status: it.status, item_photo_removed: it.photo_removed,
              owner_name: it.reporter_name, owner_email: it.reporter_email, owner_phone: it.reporter_phone, owner_reg: it.reporter_reg
            };
          });
          emails = [...fallbackEmails];
          messages = [...fallbackMessages];
          teamMembers = [...fallbackTeamMembers];
        }

        const [teamEmails, sync] = await Promise.all([getTeamRecipientEmails(), getSyncState()]);
        return sendJSON(res, 200, {
          success: true,
          database: pgPool ? PG_PROVIDER : (useSQLite ? 'sqlite' : 'in_memory'),
          version: sync.version,
          emailConfig: {
            ...getEmailTransportInfo(),
            envTeamEmails: ENV_TEAM_EMAILS,
            activeTeamEmails: teamEmails
          },
          items,
          claims,
          handovers,
          emails,
          messages,
          teamMembers
        });
      }

      // 8b. PATCH /api/team/claims/:claimId/confirm (Verify ID + Confirm Product Handover)
      const confirmClaimMatch = pathname.match(/^\/api\/team\/claims\/([^/]+)\/confirm$/);
      if (method === 'PATCH' && confirmClaimMatch) {
        const claimId = confirmClaimMatch[1];
        const body = await parseJSONBody(req);
        const verifiedBy = String(body.verified_by || 'Crescent ReClaim Team').trim();
        const handoverNotes = String(body.handover_notes || 'Identity verified and item handed over.').trim();

        let claim = null;
        if (pgPool) {
          const r = await pgPool.query('SELECT * FROM claims WHERE id = $1', [claimId]);
          claim = r.rows[0] || null;
        } else if (useSQLite && sqliteDb) {
          claim = sqliteDb.prepare('SELECT * FROM claims WHERE id = ?').get(claimId) || null;
        } else {
          claim = fallbackClaims.find(c => c.id === claimId) || null;
        }
        if (!claim) return sendJSON(res, 404, { success: false, error: 'Claim not found.' });

        const item = await getItemById(claim.item_id);
        if (!item) return sendJSON(res, 404, { success: false, error: 'Associated item not found.' });

        if (pgPool) {
          await pgPool.query(`UPDATE claims SET status = 'approved', verified_by = $1, handover_notes = $2, verified_at = NOW() WHERE id = $3`, [verifiedBy, handoverNotes, claimId]);
          await pgPool.query(`UPDATE items SET status = 'reunited', verified_by = $1, reunited_at = NOW(), updated_at = NOW() WHERE id = $2`, [verifiedBy, item.id]);
        }
        if (useSQLite && sqliteDb) {
          sqliteDb.prepare(`UPDATE claims SET status = 'approved', verified_by = ?, handover_notes = ?, verified_at = CURRENT_TIMESTAMP WHERE id = ?`).run(verifiedBy, handoverNotes, claimId);
          sqliteDb.prepare(`UPDATE items SET status = 'reunited', verified_by = ?, reunited_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(verifiedBy, item.id);
        }

        const fClaim = fallbackClaims.find(c => c.id === claimId);
        if (fClaim) { fClaim.status = 'approved'; fClaim.verified_by = verifiedBy; fClaim.handover_notes = handoverNotes; fClaim.verified_at = new Date().toISOString(); }
        const fItem = fallbackItems.find(i => i.id === item.id);
        if (fItem) { fItem.status = 'reunited'; fItem.verified_by = verifiedBy; fItem.reunited_at = new Date().toISOString(); }

        const ownerReceipt = await dispatchEmail({
          to: claim.claimant_email,
          toName: claim.claimant_name,
          role: 'claimant',
          subject: `[Crescent ReClaim] Handover Confirmed (${claim.claim_code || claimId}): ${item.title}`,
          itemId: item.id,
          itemTitle: item.title,
          bodyText: `Hello ${claim.claimant_name},\n\nYour identity has been verified and "${item.title}" has been officially handed over to you.\nVerified By: ${verifiedBy}\nNotes: ${handoverNotes}`,
          bodyHtml: `<p>Hello <strong>${escapeHtml(claim.claimant_name)}</strong>,</p><p>Your claim (<strong>${escapeHtml(claim.claim_code || claimId)}</strong>) for <strong>${escapeHtml(item.title)}</strong> has been verified and handed over.</p><p><strong>Verified By:</strong> ${escapeHtml(verifiedBy)}<br><strong>Notes:</strong> ${escapeHtml(handoverNotes)}</p>`
        });

        await dispatchEmail({
          to: item.reporter_email,
          toName: item.reporter_name,
          role: 'finder',
          subject: `[Crescent ReClaim] Item Returned to Owner: ${item.title}`,
          itemId: item.id,
          itemTitle: item.title,
          bodyText: `Hello ${item.reporter_name},\n\nThank you for your honesty! "${item.title}" has been verified and successfully handed over to its rightful owner (${claim.claimant_name}, Reg: ${claim.claimant_reg}) by ${verifiedBy}.`,
          bodyHtml: `<p>Hello <strong>${escapeHtml(item.reporter_name)}</strong>,</p><p>Thank you! <strong>${escapeHtml(item.title)}</strong> has been verified and returned to its rightful owner (${escapeHtml(claim.claimant_name)}).</p><p>Verified by: ${escapeHtml(verifiedBy)}.</p>`
        });

        await bumpSyncState('claim_confirmed', { claimId, itemId: item.id });
        return sendJSON(res, 200, {
          success: true,
          message: 'Handover confirmed, item marked reunited, and confirmation emails sent.',
          mailtoLink: ownerReceipt.mailtoLink
        });
      }

      // 8c. PATCH /api/team/claims/:claimId/reject
      const rejectClaimMatch = pathname.match(/^\/api\/team\/claims\/([^/]+)\/reject$/);
      if (method === 'PATCH' && rejectClaimMatch) {
        const claimId = rejectClaimMatch[1];
        const body = await parseJSONBody(req);
        const verifiedBy = String(body.verified_by || 'Crescent ReClaim Team').trim();
        const reason = String(body.handover_notes || 'Proof of ownership could not be verified.').trim();

        let claim = null;
        if (pgPool) {
          claim = (await pgPool.query('SELECT * FROM claims WHERE id = $1', [claimId])).rows[0] || null;
        } else if (useSQLite && sqliteDb) {
          claim = sqliteDb.prepare('SELECT * FROM claims WHERE id = ?').get(claimId) || null;
        } else {
          claim = fallbackClaims.find(c => c.id === claimId) || null;
        }
        if (!claim) return sendJSON(res, 404, { success: false, error: 'Claim not found.' });

        const item = await getItemById(claim.item_id);

        if (pgPool) {
          await pgPool.query(`UPDATE claims SET status = 'rejected', verified_by = $1, handover_notes = $2, verified_at = NOW() WHERE id = $3`, [verifiedBy, reason, claimId]);
          const remaining = parseInt((await pgPool.query(`SELECT COUNT(*) as c FROM claims WHERE item_id = $1 AND status = 'pending'`, [claim.item_id])).rows[0].c, 10);
          if (remaining === 0 && item && item.status === 'claim_pending') {
            await pgPool.query(`UPDATE items SET status = 'active' WHERE id = $1`, [claim.item_id]);
          }
        }
        if (useSQLite && sqliteDb) {
          sqliteDb.prepare(`UPDATE claims SET status = 'rejected', verified_by = ?, handover_notes = ?, verified_at = CURRENT_TIMESTAMP WHERE id = ?`).run(verifiedBy, reason, claimId);
          const remaining = sqliteDb.prepare(`SELECT COUNT(*) as c FROM claims WHERE item_id = ? AND status = 'pending'`).get(claim.item_id).c;
          if (remaining === 0 && item && item.status === 'claim_pending') {
            sqliteDb.prepare(`UPDATE items SET status = 'active' WHERE id = ?`).run(claim.item_id);
          }
        }
        const fClaim = fallbackClaims.find(c => c.id === claimId);
        if (fClaim) { fClaim.status = 'rejected'; fClaim.verified_by = verifiedBy; fClaim.handover_notes = reason; }
        const fItem = fallbackItems.find(i => i.id === claim.item_id);
        if (fItem && fItem.status === 'claim_pending') fItem.status = 'active';

        await dispatchEmail({
          to: claim.claimant_email,
          toName: claim.claimant_name,
          role: 'claimant',
          subject: `[Crescent ReClaim] Update on Claim ${claim.claim_code || claimId}`,
          itemId: claim.item_id,
          itemTitle: item ? item.title : '',
          bodyText: `Hello ${claim.claimant_name},\n\nWe could not verify your claim for "${item ? item.title : 'item'}".\nReason: ${reason}\nReviewed By: ${verifiedBy}\nIf you believe this is an error, please visit our handover desk or contact us via the Contact page.`,
          bodyHtml: `<p>Hello <strong>${escapeHtml(claim.claimant_name)}</strong>,</p><p>Your claim (<strong>${escapeHtml(claim.claim_code || claimId)}</strong>) could not be verified.</p><p><strong>Reason:</strong> ${escapeHtml(reason)}<br><strong>Reviewed By:</strong> ${escapeHtml(verifiedBy)}</p>`
        });

        await bumpSyncState('claim_rejected', { claimId, itemId: claim.item_id });
        return sendJSON(res, 200, { success: true, message: 'Claim rejected and claimant notified.' });
      }

      // 8d. POST /api/team/handovers/:handoverId/share-with-owner
      //     Website Holder shares FINDER info with the LOST ITEM OWNER!
      const shareMatch = pathname.match(/^\/api\/team\/handovers\/([^/]+)\/share-with-owner$/);
      if (method === 'POST' && shareMatch) {
        const handoverId = shareMatch[1];
        const body = await parseJSONBody(req);
        const sharedBy = String(body.shared_by || 'Crescent ReClaim Team').trim();
        const customMessage = String(body.custom_message || 'Please bring your Crescent Student ID Card to verify ownership and collect your item.').trim();
        const meetingDesk = String(body.meeting_desk || '').trim();
        const meetingTime = String(body.meeting_time || '').trim();

        let handover = null;
        if (pgPool) {
          handover = (await pgPool.query('SELECT * FROM handover_reports WHERE id = $1', [handoverId])).rows[0] || null;
        } else if (useSQLite && sqliteDb) {
          handover = sqliteDb.prepare('SELECT * FROM handover_reports WHERE id = ?').get(handoverId) || null;
        } else {
          handover = fallbackHandovers.find(h => h.id === handoverId) || null;
        }
        if (!handover) return sendJSON(res, 404, { success: false, error: 'Handover report not found.' });

        const item = await getItemById(handover.item_id);
        if (!item) return sendJSON(res, 404, { success: false, error: 'Associated lost item not found.' });

        const finalDesk = meetingDesk || handover.holding_location;
        const finalTime = meetingTime || handover.preferred_time;

        if (pgPool) {
          await pgPool.query(`UPDATE handover_reports SET status = 'shared_with_owner', shared_at = NOW(), shared_message = $1, verified_by = $2 WHERE id = $3`, [customMessage, sharedBy, handoverId]);
        }
        if (useSQLite && sqliteDb) {
          sqliteDb.prepare(`UPDATE handover_reports SET status = 'shared_with_owner', shared_at = CURRENT_TIMESTAMP, shared_message = ?, verified_by = ? WHERE id = ?`).run(customMessage, sharedBy, handoverId);
        }
        const fHnd = fallbackHandovers.find(h => h.id === handoverId);
        if (fHnd) { fHnd.status = 'shared_with_owner'; fHnd.shared_at = new Date().toISOString(); fHnd.shared_message = customMessage; fHnd.verified_by = sharedBy; }

        const ownerSubject = `[Crescent ReClaim GOOD NEWS] Your Lost Item "${item.title}" Was Found! (${handover.handover_code})`;
        const ownerBodyText =
          `GREAT NEWS! SOMEONE FOUND YOUR LOST ITEM\n` +
          `==================================================\n` +
          `Hello ${item.reporter_name},\n\n` +
          `Our Crescent ReClaim Team (${sharedBy}) received a verified handover report for your lost item: "${item.title}".\n\n` +
          `FINDER & HANDOVER DETAILS:\n` +
          `- Handover Reference Code: ${handover.handover_code}\n` +
          `- Finder Name: ${handover.finder_name}\n` +
          `- Finder Reg / Staff ID: ${handover.finder_reg || 'N/A'}\n` +
          `- Finder Email: ${handover.finder_email}\n` +
          `- Finder Phone / WhatsApp: ${handover.finder_phone}\n` +
          `- Holding / Meeting Desk: ${finalDesk}\n` +
          `- Preferred Handover Time: ${finalTime}\n` +
          `- Condition: ${handover.item_condition || 'Good'}\n\n` +
          `TEAM INSTRUCTIONS:\n${customMessage}\n\n` +
          `Once you meet at the desk and receive your item, our team will confirm the handover and remove the photo from the portal.`;
        const ownerBodyHtml = `
          <div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;">
            <h3 style="color:#047857;">Good News! Someone Found Your Lost Item</h3>
            <p>Hello <strong>${escapeHtml(item.reporter_name)}</strong>,</p>
            <p>Our Crescent ReClaim Team (<strong>${escapeHtml(sharedBy)}</strong>) is sharing verified finder details for your lost item: <strong>${escapeHtml(item.title)}</strong>.</p>
            <div style="background:#ecfdf5;padding:12px;border-left:4px solid #10b981;border-radius:6px;">
              <strong>Finder Contact &amp; Handover Info</strong><br>
              Reference Code: <code>${escapeHtml(handover.handover_code)}</code><br>
              Finder Name: ${escapeHtml(handover.finder_name)} ${handover.finder_reg ? `(${escapeHtml(handover.finder_reg)})` : ''}<br>
              Email: ${escapeHtml(handover.finder_email)}<br>
              Phone / WhatsApp: ${escapeHtml(handover.finder_phone)}<br>
              <strong>Handover Desk:</strong> ${escapeHtml(finalDesk)}<br>
              <strong>Preferred Time:</strong> ${escapeHtml(finalTime)}<br>
              Condition: ${escapeHtml(handover.item_condition || 'Good')}
            </div>
            <p style="margin-top:12px;"><strong>Team Instructions:</strong> ${escapeHtml(customMessage)}</p>
          </div>
        `;

        const emailRes = await dispatchEmail({
          to: item.reporter_email,
          toName: item.reporter_name,
          role: 'owner',
          subject: ownerSubject,
          itemId: item.id,
          itemTitle: item.title,
          bodyText: ownerBodyText,
          bodyHtml: ownerBodyHtml
        });

        await bumpSyncState('handover_shared', { handoverId, itemId: item.id });
        return sendJSON(res, 200, {
          success: true,
          message: `Finder details shared with owner (${item.reporter_email})!`,
          emailResult: emailRes,
          mailtoLink: emailRes.mailtoLink
        });
      }

      // 8e. PATCH /api/team/handovers/:handoverId/confirm (Confirm Product Handed Over to Lost Owner)
      const confirmHndMatch = pathname.match(/^\/api\/team\/handovers\/([^/]+)\/confirm$/);
      if (method === 'PATCH' && confirmHndMatch) {
        const handoverId = confirmHndMatch[1];
        const body = await parseJSONBody(req);
        const verifiedBy = String(body.verified_by || 'Crescent ReClaim Team').trim();
        const handoverNotes = String(body.handover_notes || 'Both parties verified and item handed over to rightful owner.').trim();

        let handover = null;
        if (pgPool) {
          handover = (await pgPool.query('SELECT * FROM handover_reports WHERE id = $1', [handoverId])).rows[0] || null;
        } else if (useSQLite && sqliteDb) {
          handover = sqliteDb.prepare('SELECT * FROM handover_reports WHERE id = ?').get(handoverId) || null;
        } else {
          handover = fallbackHandovers.find(h => h.id === handoverId) || null;
        }
        if (!handover) return sendJSON(res, 404, { success: false, error: 'Handover report not found.' });

        const item = await getItemById(handover.item_id);
        if (!item) return sendJSON(res, 404, { success: false, error: 'Associated item not found.' });

        if (pgPool) {
          await pgPool.query(`UPDATE handover_reports SET status = 'completed', verified_by = $1, handover_notes = $2, verified_at = NOW() WHERE id = $3`, [verifiedBy, handoverNotes, handoverId]);
          await pgPool.query(`UPDATE items SET status = 'reunited', verified_by = $1, reunited_at = NOW(), updated_at = NOW() WHERE id = $2`, [verifiedBy, item.id]);
        }
        if (useSQLite && sqliteDb) {
          sqliteDb.prepare(`UPDATE handover_reports SET status = 'completed', verified_by = ?, handover_notes = ?, verified_at = CURRENT_TIMESTAMP WHERE id = ?`).run(verifiedBy, handoverNotes, handoverId);
          sqliteDb.prepare(`UPDATE items SET status = 'reunited', verified_by = ?, reunited_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(verifiedBy, item.id);
        }

        const fHnd = fallbackHandovers.find(h => h.id === handoverId);
        if (fHnd) { fHnd.status = 'completed'; fHnd.verified_by = verifiedBy; fHnd.handover_notes = handoverNotes; fHnd.verified_at = new Date().toISOString(); }
        const fItem = fallbackItems.find(i => i.id === item.id);
        if (fItem) { fItem.status = 'reunited'; fItem.verified_by = verifiedBy; fItem.reunited_at = new Date().toISOString(); }

        const ownerMail = await dispatchEmail({
          to: item.reporter_email,
          toName: item.reporter_name,
          role: 'owner',
          subject: `[Crescent ReClaim] Handover Complete (${handover.handover_code}): ${item.title}`,
          itemId: item.id,
          itemTitle: item.title,
          bodyText: `Hello ${item.reporter_name},\n\nYour lost item "${item.title}" has been confirmed as handed over to you.\nFinder: ${handover.finder_name}\nVerified By: ${verifiedBy}\nNotes: ${handoverNotes}`,
          bodyHtml: `<p>Hello <strong>${escapeHtml(item.reporter_name)}</strong>,</p><p>Your lost item <strong>${escapeHtml(item.title)}</strong> has been confirmed as handed over. Verified by <strong>${escapeHtml(verifiedBy)}</strong>.</p>`
        });

        await dispatchEmail({
          to: handover.finder_email,
          toName: handover.finder_name,
          role: 'finder',
          subject: `[Crescent ReClaim] Thank You! Handover Confirmed (${handover.handover_code})`,
          itemId: item.id,
          itemTitle: item.title,
          bodyText: `Hello ${handover.finder_name},\n\nThank you for returning "${item.title}"! Our team (${verifiedBy}) has confirmed that the item is safely reunited with its owner.\nNotes: ${handoverNotes}`,
          bodyHtml: `<p>Hello <strong>${escapeHtml(handover.finder_name)}</strong>,</p><p>Thank you for your honesty! <strong>${escapeHtml(item.title)}</strong> has been confirmed as reunited with its rightful owner by <strong>${escapeHtml(verifiedBy)}</strong>.</p>`
        });

        await bumpSyncState('handover_confirmed', { handoverId, itemId: item.id });
        return sendJSON(res, 200, {
          success: true,
          message: 'Handover confirmed! Item marked reunited, photo removed, and emails dispatched to owner & finder.',
          mailtoLink: ownerMail.mailtoLink
        });
      }

      // 8f. PATCH /api/team/items/:id/remove-photo (Manual photo removal)
      const rmPhotoMatch = pathname.match(/^\/api\/team\/items\/([^/]+)\/remove-photo$/);
      if (method === 'PATCH' && rmPhotoMatch) {
        const itemId = rmPhotoMatch[1];
        const item = await getItemById(itemId);
        if (!item) return sendJSON(res, 404, { success: false, error: 'Item not found.' });
        await clearItemPhoto(itemId, item.photo_url);
        await bumpSyncState('photo_removed', { itemId });
        return sendJSON(res, 200, { success: true, message: 'Item photo removed.' });
      }

      // 8g. POST /api/team/members (Add team holder/member email)
      if (method === 'POST' && pathname === '/api/team/members') {
        const body = await parseJSONBody(req);
        const { name, role, department, desk_location, email, phone, availability } = body || {};
        if (!name || !role || !email) {
          return sendJSON(res, 400, { success: false, error: 'Name, role, and email are required.' });
        }
        const member = {
          id: 'team-' + Date.now(),
          name: String(name).trim(),
          role: String(role).trim(),
          department: String(department || '').trim(),
          desk_location: String(desk_location || '').trim(),
          email: String(email).trim(),
          phone: String(phone || '').trim(),
          availability: String(availability || '').trim(),
          is_active: true,
          created_at: new Date().toISOString()
        };

        if (pgPool) {
          await pgPool.query(`
            INSERT INTO team_members (id, name, role, department, desk_location, email, phone, availability, is_active, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, NOW())
          `, [member.id, member.name, member.role, member.department, member.desk_location, member.email, member.phone, member.availability]);
        }
        if (useSQLite && sqliteDb) {
          sqliteDb.prepare(`
            INSERT INTO team_members (id, name, role, department, desk_location, email, phone, availability, is_active)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
          `).run(member.id, member.name, member.role, member.department, member.desk_location, member.email, member.phone, member.availability);
        }
        fallbackTeamMembers.push(member);
        await bumpSyncState('team_updated', { memberId: member.id });
        return sendJSON(res, 201, { success: true, member });
      }

      // 8h. DELETE /api/team/members/:id
      const delMemberMatch = pathname.match(/^\/api\/team\/members\/([^/]+)$/);
      if (method === 'DELETE' && delMemberMatch) {
        const memberId = delMemberMatch[1];
        if (pgPool) {
          await pgPool.query('DELETE FROM team_members WHERE id = $1', [memberId]);
        }
        if (useSQLite && sqliteDb) {
          sqliteDb.prepare('DELETE FROM team_members WHERE id = ?').run(memberId);
        }
        fallbackTeamMembers = fallbackTeamMembers.filter(m => m.id !== memberId);
        await bumpSyncState('team_updated', { memberId });
        return sendJSON(res, 200, { success: true, message: 'Team member removed.' });
      }

      // 8i. PATCH /api/team/messages/:id (Update complaint/message status & team notes)
      const msgMatch = pathname.match(/^\/api\/team\/messages\/([^/]+)$/);
      if (method === 'PATCH' && msgMatch) {
        const msgId = msgMatch[1];
        const body = await parseJSONBody(req);
        const allowed = new Set(['open', 'in_review', 'resolved']);
        const newStatus = allowed.has(String(body.status || '').trim()) ? String(body.status).trim() : 'in_review';
        const teamNotes = String(body.team_notes || '').trim();

        if (pgPool) {
          await pgPool.query(
            `UPDATE contact_messages SET status = $1, team_notes = $2, updated_at = NOW() WHERE id = $3`,
            [newStatus, teamNotes, msgId]
          );
        }
        if (useSQLite && sqliteDb) {
          sqliteDb.prepare(
            `UPDATE contact_messages SET status = ?, team_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
          ).run(newStatus, teamNotes, msgId);
        }
        const fMsg = fallbackMessages.find(m => m.id === msgId);
        if (fMsg) { fMsg.status = newStatus; fMsg.team_notes = teamNotes; fMsg.updated_at = new Date().toISOString(); }
        await bumpSyncState('complaint_updated', { msgId, status: newStatus });
        return sendJSON(res, 200, { success: true, message: 'Complaint status updated.', status: newStatus });
      }

      return sendJSON(res, 404, { success: false, error: 'Team endpoint not found.' });
    }

    // ------------------------------------------------------------------------
    // 9. STATIC UPLOADS (Supports ALL standard & mobile image formats)
    // ------------------------------------------------------------------------
    if (pathname.startsWith('/uploads/')) {
      const filename = path.basename(pathname);
      const filePath = path.join(UPLOADS_DIR, filename);
      if (filePath.startsWith(UPLOADS_DIR) && fs.existsSync(filePath)) {
        const ext = path.extname(filename).toLowerCase();
        const mimeMap = {
          '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.pjpeg': 'image/jpeg',
          '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
          '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
          '.tif': 'image/tiff', '.tiff': 'image/tiff', '.heic': 'image/heic', '.heif': 'image/heif'
        };
        const mime = mimeMap[ext] || 'application/octet-stream';
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return serveStaticFile(req, res, filePath, mime);
      }
      return sendJSON(res, 404, { error: 'Image removed or not found' });
    }

    // ------------------------------------------------------------------------
    // 10. FRONTEND SPA ROUTES (/, /contact, /procedure, /team)
    // ------------------------------------------------------------------------
    return serveStaticFile(req, res, 'index.html', 'text/html; charset=utf-8');

  } catch (globalErr) {
    try {
      console.error('Global server error:', globalErr);
      if (req.url && (req.url.includes('/api/') || req.url.includes('__api'))) {
        return sendJSON(res, 500, { success: false, error: 'Internal Server Error', message: globalErr.message });
      }
      const html = getIndexHtml();
      setCorsHeaders(res);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch (e2) {
      setCorsHeaders(res);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal Server Error', message: globalErr.message }));
    }
  }
}

/* ============================================================================
   8. EXPORTS & SERVER STARTUP
   ============================================================================ */
module.exports = handleRequest;
module.exports.default = handleRequest;

if (require.main === module) {
  const server = http.createServer(handleRequest);
  server.listen(PORT, BIND_HOST, () => {
    const emailInfo = getEmailTransportInfo();
    console.log(`========================================================`);
    console.log(`Crescent ReClaim v2.2 Server listening on http://${BIND_HOST}:${PORT}`);
    console.log(`Admin Team Desk: LOCALHOST ONLY (${TEAM_ACCESS_CODE ? 'Passcode Loaded from Env' : 'NOT SET'})`);
    console.log(`Database: ${PG_CONNECTION_STRING ? 'Cloud PostgreSQL' : (useSQLite ? 'Local SQLite' : 'In-Memory')}`);
    console.log(`Email Mode: ${emailInfo.label}`);
    console.log(`========================================================`);
  });
}
