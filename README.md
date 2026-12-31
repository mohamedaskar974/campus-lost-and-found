# Crescent ReClaim — Campus Lost & Found Portal (v2)

**Author:** M. MOHAMED ASKAR  
**Reg No:** 240071601159  
**Degree:** II B.Sc. Computer Science  
**Institution:** B.S. Abdur Rahman Crescent Institute of Science & Technology  
**Faculty Guide:** Dr. K. Palanivel, M.Sc., M.Phil., Ph.D., N.E.T., Assistant Professor  

---

## 🌟 What's New in v2 (Verified Handover & Privacy Upgrade)
1. **Automatic Photo Removal on Claim & Handover:** As soon as a claim is submitted (or a handover is confirmed), the item's `photo_url` is cleared from the database, any local uploaded file is deleted, and the public card shows a privacy-protected placeholder (`Photo Removed for Privacy` / `Photo Removed • Returned to Owner`).
2. **Finder Handover Form for Lost Items:** Clicking **"I Found This!"** on a lost item opens a dedicated handover form collecting the finder's name, reg/staff ID, phone, email, current holding desk, preferred time, condition, and notes. It generates a `HND-XXXXXX` code and forwards an email to the Website Holder & Team Members.
3. **Share Finder Info with Lost Item Owner:** Inside the **Team Desk (`/team`)**, the Website Holder can review finder reports and click **"Share Finder Info with Owner (Email)"** to securely email the lost item's owner with the finder's details, desk location, time, and instructions.
4. **Contact & Handover Procedure Page (`/contact`):** Dedicated page with step-by-step handover workflows (Lost / Found / Claim tracks), active Team Holder contact directory, Campus Handover Desks, and a direct inquiry form that forwards to team members.
5. **Team Verification Desk (`/team`):** Passcode-protected dashboard for website team members to:
   - Verify claimant ID & ownership proof checklist before clicking **"Confirm Identity & Handover Item"**
   - Reject unverified claims with a reason
   - Share finder info with lost owners & confirm handovers complete
   - Manage active Team Member forwarding emails
   - Inspect the **Email Audit Log** and **Contact Page Messages**
   - Manually remove any item photo if needed
6. **Multi-Provider Email Engine:**
   - Supports **Gmail SMTP** (`nodemailer`) via `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`
   - Supports **Resend Cloud Email API** via `RESEND_API_KEY`
   - Always logs every outbound email in `email_logs` and provides a one-click **`mailto:`** fallback when live email env vars are not yet configured.

---

## 🔐 Environment Variables (Vercel / `.env`)
See [`.env.example`](.env.example):
- `DATABASE_URL` — Neon / Supabase / Vercel Postgres connection string (optional; falls back to SQLite locally)
- `TEAM_ACCESS_CODE` — Passcode to unlock `/team` (default: `crescent2026` — **change this in Vercel for production!**)
- `TEAM_EMAILS` — Comma-separated extra team emails to receive forwarded notifications
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` — For automatic live email delivery via Gmail App Password or SMTP
- `RESEND_API_KEY`, `MAIL_FROM` — Alternative live email delivery via Resend

---

## 🔌 REST API Endpoints

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Server, DB & email transport status |
| `GET` | `/api/items` | Public | List items (contact info masked, removed photos hidden) |
| `POST` | `/api/items` | Public | Create a lost/found report (notifies team) |
| `POST` | `/api/items/:id/claim` | Public | Claim found item → **removes photo** + forwards email to team (`CLM-XXXXXX`) |
| `POST` | `/api/items/:id/finder-handover` | Public | Finder submits handover details for lost item → emails team (`HND-XXXXXX`) |
| `GET` | `/api/team/contacts` | Public | Active Website Holders / Team directory for `/contact` |
| `POST` | `/api/contact` | Public | Contact form → saves & forwards email to team |
| `GET` | `/api/metrics` | Public | Real-time portal metrics |
| `POST` | `/api/team/login` | Public | Verify `TEAM_ACCESS_CODE` |
| `GET` | `/api/team/dashboard` | `X-Team-Code` | Claims, handovers, items, emails, messages & team directory |
| `PATCH` | `/api/team/claims/:id/confirm` | `X-Team-Code` | Verify claimant ID & confirm handover (marks reunited, removes photo, emails both) |
| `PATCH` | `/api/team/claims/:id/reject` | `X-Team-Code` | Reject claim & notify claimant |
| `POST` | `/api/team/handovers/:id/share-with-owner` | `X-Team-Code` | Email verified finder details to the lost item owner |
| `PATCH` | `/api/team/handovers/:id/confirm` | `X-Team-Code` | Confirm product handed over (marks reunited, removes photo, emails both) |
| `PATCH` | `/api/team/items/:id/remove-photo` | `X-Team-Code` | Manually remove an item photo |
| `POST` / `DELETE` | `/api/team/members` | `X-Team-Code` | Manage active team forwarding email recipients |

---

## 🚀 Running Locally
```bash
npm install
npm run build   # syncs htmlTemplate.js from index.html
npm start       # runs server on http://localhost:5000
```
