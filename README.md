# Compare Legal

Price comparison for UK high-street legal services (conveyancing, wills & attorneys, probate & estates, family) at comparelegal.com.

## Structure
- `src/app.html` — the whole app (markup, styles, script). Edit this.
- `build.py` — wraps `src/app.html` into `public/index.html` for static hosting.
- `public/vendor/` — bundled supabase-js (no third-party CDN at runtime).
- `render.yaml` — Render static site config (comparelegal.com and www).
- `content/posts/*.md` — blog guides (Markdown with a short front-matter header). Add a file, push, and it's live.
- `site/sitegen.py` — builds the static SEO pages at deploy time: `/blog/`, `/blog/<slug>/`, category pages, an RSS feed,
  `/<service>/`, `/<service>/<nation>/`, `/<service>/<nation>/<city>/` for every city in the app, `/solicitors/`, `sitemap.xml` and `robots.txt`.
- `site/site.css` — styles for those pages.
- `/firms/<name>-<id6>/` — a profile page per live firm (built from Supabase). The portal's badge code links here; the slug rule is in both `site/sitegen.py` (`firm_slug`) and `src/app.html` (`firmSlug`), keep them in step.
- `public/fonts/` — self-hosted fonts (no Google Fonts requests). `public/badge.svg` — the firm badge.
- Search-result icon: pages link `favicon.ico`, `favicon-96.png`, `favicon-192.png` and `apple-touch-icon.png` (raster, because Google's favicon guidelines don't list SVG). Regenerate all four from the `LOGO` mark if the logo changes, and keep the URLs the same.
- Look and feel: Bricolage Grotesque for headings and prices, Figtree for body text, evergreen `#0E6B4F` with a gold highlighter `#FFC94A`. The colour tokens at the top of `src/app.html` and `site/site.css` must match. The logo mark is the `LOGO` constant in `site/sitegen.py` (also inline in `src/app.html`, `public/badge.svg` and `public/logo.png`).

## Blog and local pages
- Services: `conveyancing`, `wills`, `probate`, `family-law`. Nations: `england`, `wales`, `scotland`, `northern-ireland`.
- Live, non-sample firms are read from Supabase at build time and listed on the nearest city pages (within 25 miles).
- A city page is `noindex` and left out of the sitemap until at least 3 real firms are within 25 miles
  (`LOCAL_INDEX_MIN_FIRMS` in `site/sitegen.py`). This stops Google seeing hundreds of near-empty doorway pages.
- `.github/workflows/rebuild.yml` triggers a nightly Render deploy so new firms show up; it needs the `RENDER_DEPLOY_HOOK` secret.
- Post front matter: `title`, `short` (breadcrumb), `description`, `date`, `updated`, `category` (a service slug),
  `nations` (list), `service` (app service id for the call to action). A `## Frequently asked questions` section with `###` questions
  becomes FAQ structured data automatically. Set `draft: true` to hold a post back.
- Deep links into the app: `/#results?svc=purchase&nation=Northern%20Ireland&city=Belfast`.

## Backend (Supabase project `comparelegal`, ref dtsxrmmdnyjmplhoyinv, London)
- `firms` — one row per firm account (created automatically on sign-up from the firm name and nation), plus 18 seeded sample firms (`sample = true`, cannot receive enquiries).
- `enquiries` — quote requests; anyone can create one for a live, non-sample firm; only that firm can read them.
- Storage bucket `logos` — public read; each account can only write inside its own folder.
- Row-level security on everything; the browser only uses the publishable key.

## To do before scaling up
- Custom SMTP in Supabase Auth (e.g. Resend) so confirmation and password-reset emails reach any address.
- Privacy notice and terms for consumers and firms.
- Remove sample firms once enough real firms have listed: `delete from firms where sample;`

## Enquiry emails
- `supabase/functions/notify-enquiry/` emails the firm (or the account owner if the firm has no enquiries email) through Resend, with the client as reply-to. Each enquiry is emailed once (`enquiries.emailed_at`), only for live non-sample firms, and at most 40 an hour per firm.
- `supabase/migrations/20261113150000_enquiry_emails.sql` adds `emailed_at` and a trigger that calls the function after each insert (pg_net).
- Function secrets: `RESEND_API_KEY`, `MAIL_FROM`. Deploy with JWT verification off. Without the secrets, the function does nothing and enquiries still appear in the portal.
- Tests: `node --experimental-strip-types --test tests/notify-enquiry.test.ts`

## Premium and the admin dashboard
- One switch per firm, `firm_tools.premium`, unlocks every Premium tool: Matter Pack, Client Intake, Stage Tracker and e-signing. Firms can read their own flag but can't write it. A future Stripe webhook can set it with the service role.
- The locks are in Supabase, not the page: the Matter Pack and Stage Tracker run in the `premium-tools` edge function, which refuses firms without Premium; Client Intake files go to the private `client-docs` bucket, whose storage policies need Premium; e-signing's functions check the same flag.
- Admin page: `/#admin`. It only appears for accounts in `public.admins`. Its data comes from `admin_firms()` and the Premium switch calls `admin_set_premium()`; both refuse anyone who isn't an admin. Every change is logged in `premium_log`.
- `supabase/migrations/20261215000000_premium_admin.sql` adds all of this. Then make yourself an admin in the SQL editor:
  `insert into public.admins (user_id) select id from auth.users where email = '<your sign-in email>';`
- Deploy `premium-tools` with JWT verification on: `supabase functions deploy premium-tools`.
- Tests: `node --experimental-strip-types --test tests/premium-tools.test.ts`, and on a scratch Postgres
  `psql -v ON_ERROR_STOP=1 -f tests/sql/premium_stub.sql -f supabase/migrations/20261215000000_premium_admin.sql -f tests/sql/premium_admin.test.sql`.

## E-signing (Premium)
Firms send PDFs for signature from the portal's **E-signing** tab. Signers open `/sign/#t=<token>` (no account). Ported from Scriptum's signing engine (hash-chained audit trail, sealed PDF, certificate) and extended for HM Land Registry practice guide 82, so firms can e-sign deeds in England and Wales:
- **Deed envelopes** (`kind = 'hmlr_deed'`): one deed; the firm confirms every party has a conveyancer and enters each signatory's and witness's email and mobile; each signatory needs a witness (except a company signing by two authorised signatories, or an assent of unregistered land); witnesses must have their own email and phone.
- Signatory and witness each enter a **six-digit code texted** to that mobile (Twilio) before they can sign. The witness's turn starts only after their signatory has signed; both confirm the witness was physically present, and the witness gives their address.
- When everyone has signed, the envelope waits as **Ready to date**. A conveyancer dates it in the portal (PG82 step 6), and only then is it stamped, sealed and the audit report made. The firm is emailed both. The audit report is for the file, not for lodging.
- Standard envelopes (letters, forms, contracts) can also ask for texted codes. Wills, LPAs, Scottish and Northern Irish deeds are out of scope.

Pieces:
- `supabase/migrations/20261214000000_esign.sql`: `firm_tools` (the Premium switch: `premium`, shared by every premium tool), `esign_*` tables (RLS on, service role only), the private `esign` storage bucket (firms may upload only to `<uid>/uploads/`), and the `esign_append_audit`, `esign_submit_signature`, `esign_date_deed` functions.
- Edge functions: `esign-create` and `esign-firm` (JWT on), `esign-signer` (deploy with `--no-verify-jwt`; the emailed token is the authorisation). Shared code in `supabase/functions/_shared/esign/`.
- `public/sign/index.html`: the signer page. `public/vendor/pdfjs-4.10.38/`: PDF.js, self-hosted.
- Switch a firm on: `insert into firm_tools (firm_id, premium) values ('<firm id>', true) on conflict (firm_id) do update set premium = true;`
- Function secrets: `ESIGN_SECRET` (32+ random characters; encrypts seal keys and links, so don't change it once used), `TWILIO_ACCOUNT_SID` (AC...), either `TWILIO_API_KEY_SID` (SK...) with `TWILIO_API_KEY_SECRET` or `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM` (a number or an alphanumeric sender such as `CompareLgl`) or `TWILIO_MESSAGING_SERVICE_SID`. Also uses `RESEND_API_KEY` and `MAIL_FROM`, and optional `APP_URL` (default `https://comparelegal.com`). Without Twilio, deeds can't be sent; standard envelopes without codes still work.
- Typed signatures use the Compare Legal Signature font (a renamed subset of Dancing Script, SIL OFL, `public/fonts/signature.*`). The signing page and the sealed PDF share one layout (`_shared/esign/signature-layout.ts`), so the signer sees what the signed PDF shows. The sealing code reads `/fonts/signature.ttf` from `APP_URL` and checks it against the hash pinned in `signature-font.ts`. If the font can't be read, it falls back to plain italic. If you change the font file, update that hash.
- Tests: `deno test -A supabase/functions/_shared/esign/` and
  `psql -v ON_ERROR_STOP=1 -f tests/sql/00_stub.sql -f supabase/migrations/20261214000000_esign.sql -f tests/sql/esign.test.sql` on an empty Postgres.
- The seal is self-signed per firm: PDF readers show the document as unchanged since sealing, with the signer as "unknown". A trusted (AATL) certificate can be added later.
