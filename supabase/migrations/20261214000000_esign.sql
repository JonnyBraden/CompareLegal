-- E-signing for firms, ported from Scriptum's signing engine and extended for
-- HM Land Registry practice guide 82 (conveyancer-certified electronic
-- signatures on deeds in England and Wales):
--   * every signatory and witness has a mobile number entered by the firm and
--     must enter a six-digit one-time code sent to it by text before signing;
--   * a witness signs only after the signatory they witness, and gives their
--     address; both confirm the witness was physically present;
--   * once everyone has signed, a conveyancer at the firm dates the deed inside
--     the platform. Only then is it sealed and the audit report produced.
--
-- E-signing is a Premium tool, switched on per firm by firm_tools.premium (the
-- one Premium flag for every premium tool; firms cannot write it). Every table is written only by the esign-* edge functions
-- (service role). Firms read their own envelopes through those functions.
-- Safe to run more than once.

create extension if not exists pgcrypto;

-- PREMIUM SWITCH ---------------------------------------------------------------
-- Kept off the firms row because firm owners can update that row themselves.
create table if not exists public.firm_tools (
  firm_id text primary key references public.firms(id) on delete cascade,
  premium boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.firm_tools enable row level security;
drop policy if exists "Owners read own tools" on public.firm_tools;
create policy "Owners read own tools" on public.firm_tools for select
  using (exists (select 1 from public.firms f where f.id = firm_tools.firm_id and f.owner = (select auth.uid())));

-- ENVELOPES --------------------------------------------------------------------
create table if not exists public.esign_envelopes (
  id uuid primary key default gen_random_uuid(),
  firm_id text not null references public.firms(id) on delete cascade,
  created_by uuid not null,
  -- 'standard': letters, forms, contracts. 'hmlr_deed': a deed to be lodged at
  -- HM Land Registry under practice guide 82.
  kind text not null default 'standard' check (kind in ('standard', 'hmlr_deed')),
  title text not null check (char_length(title) between 1 and 200),
  matter_ref text check (matter_ref is null or char_length(matter_ref) <= 80),
  message text check (message is null or char_length(message) <= 2000),
  -- Standard envelopes may also ask signers for a texted code.
  require_code boolean not null default false,
  -- Deeds only: no witness, for the two PG82 exceptions.
  witness_exempt text check (witness_exempt is null or witness_exempt in ('company_two_signatories', 'unregistered_assent')),
  signing_order text not null default 'any' check (signing_order in ('any', 'sequential')),
  status text not null default 'draft'
    check (status in ('draft', 'sent', 'partially_signed', 'awaiting_date', 'completed', 'declined', 'voided')),
  certificate_path text,
  dated_text text,
  dated_by_name text,
  dated_at timestamptz,
  void_reason text,
  last_reminded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  completed_at timestamptz,
  voided_at timestamptz
);
create index if not exists esign_envelopes_firm_idx on public.esign_envelopes (firm_id, created_at desc);

-- DOCUMENTS --------------------------------------------------------------------
create table if not exists public.esign_documents (
  id uuid primary key default gen_random_uuid(),
  envelope_id uuid not null references public.esign_envelopes(id) on delete cascade,
  position integer not null check (position >= 1),
  title text not null check (char_length(title) between 1 and 200),
  source_pdf_path text not null,
  page_count integer check (page_count is null or page_count >= 1),
  source_sha256 text,
  sealed_pdf_path text,
  sealed_sha256 text,
  created_at timestamptz not null default now(),
  unique (envelope_id, position),
  unique (id, envelope_id)
);

-- RECIPIENTS -------------------------------------------------------------------
create table if not exists public.esign_recipients (
  id uuid primary key default gen_random_uuid(),
  envelope_id uuid not null references public.esign_envelopes(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  email text not null check (char_length(email) between 3 and 200),
  -- E.164, entered by the firm (PG82 step 1). Required on deeds.
  mobile text check (mobile is null or mobile ~ '^\+[1-9][0-9]{7,14}$'),
  role text not null default 'signer' check (role in ('signer', 'witness', 'cc')),
  witness_for_recipient_id uuid references public.esign_recipients(id) on delete cascade,
  sign_order integer not null default 1,
  status text not null default 'pending' check (status in ('pending', 'sent', 'viewed', 'signed', 'declined')),
  access_token_hash text,
  access_token_enc text,
  -- One-time code: an HMAC of the code, never the code itself.
  otp_hash text,
  otp_expires_at timestamptz,
  otp_attempts integer not null default 0,
  otp_sends integer not null default 0,
  otp_window_start timestamptz,
  otp_verified_at timestamptz,
  witness_address text,
  attestation text,
  decline_reason text,
  last_sent_at timestamptz,
  viewed_at timestamptz,
  signed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint esign_recipients_witness_not_self check (witness_for_recipient_id is null or witness_for_recipient_id <> id)
);
create index if not exists esign_recipients_envelope_idx on public.esign_recipients (envelope_id, sign_order);
create unique index if not exists esign_recipients_token_idx on public.esign_recipients (access_token_hash) where access_token_hash is not null;
create unique index if not exists esign_recipients_one_witness_each on public.esign_recipients (witness_for_recipient_id) where witness_for_recipient_id is not null;

-- FIELDS -----------------------------------------------------------------------
-- Boxes on a page, in PDF points (origin bottom-left). A 'deed_date' box has no
-- recipient: the conveyancer fills it when dating the deed.
create table if not exists public.esign_fields (
  id uuid primary key default gen_random_uuid(),
  envelope_id uuid not null references public.esign_envelopes(id) on delete cascade,
  document_id uuid not null,
  recipient_id uuid references public.esign_recipients(id) on delete cascade,
  type text not null check (type in ('signature', 'initials', 'date_signed', 'name', 'text', 'checkbox', 'deed_date')),
  page integer not null check (page >= 1),
  x numeric not null, y numeric not null,
  w numeric not null check (w > 0), h numeric not null check (h > 0),
  required boolean not null default true,
  label text check (label is null or char_length(label) <= 120),
  value text,
  created_at timestamptz not null default now(),
  constraint esign_fields_document_fk foreign key (document_id, envelope_id)
    references public.esign_documents (id, envelope_id) on delete cascade,
  constraint esign_fields_owner check ((type = 'deed_date') = (recipient_id is null))
);
create index if not exists esign_fields_envelope_idx on public.esign_fields (envelope_id);
create index if not exists esign_fields_recipient_idx on public.esign_fields (recipient_id);

-- AUDIT (hash chain) -----------------------------------------------------------
create table if not exists public.esign_audit_events (
  id uuid primary key default gen_random_uuid(),
  envelope_id uuid not null references public.esign_envelopes(id) on delete cascade,
  sequence integer not null,
  type text not null,
  recipient_id uuid references public.esign_recipients(id) on delete set null,
  actor_email text,
  ip_address text,
  user_agent text,
  data jsonb not null default '{}'::jsonb,
  prev_hash text,
  hash text not null,
  occurred_at timestamptz not null default now(),
  unique (envelope_id, sequence)
);

-- SEAL KEYS (one per firm, private key encrypted with ESIGN_SECRET) --------------
create table if not exists public.esign_seal_keys (
  id uuid primary key default gen_random_uuid(),
  firm_id text not null references public.firms(id) on delete cascade,
  certificate_chain_pem text[] not null,
  common_name text not null,
  encrypted_private_key text,
  created_at timestamptz not null default now(),
  retired_at timestamptz
);
create unique index if not exists esign_seal_keys_one_active on public.esign_seal_keys (firm_id) where retired_at is null;

-- RLS: on everywhere, no policies, so only the service role reads or writes.
alter table public.esign_envelopes enable row level security;
alter table public.esign_documents enable row level security;
alter table public.esign_recipients enable row level security;
alter table public.esign_fields enable row level security;
alter table public.esign_audit_events enable row level security;
alter table public.esign_seal_keys enable row level security;
-- And no table rights for browser roles at all (Supabase grants them on new
-- public tables by default), so a direct read fails rather than returning
-- nothing. firm_tools stays readable (owners see their own row) but not writable.
revoke all on public.esign_envelopes, public.esign_documents, public.esign_recipients,
  public.esign_fields, public.esign_audit_events, public.esign_seal_keys from anon, authenticated;
revoke insert, update, delete, truncate on public.firm_tools from anon, authenticated;

-- STORAGE ----------------------------------------------------------------------
-- Private bucket. A firm uploads the PDF to be signed into its own folder
-- (<user id>/uploads/...); everything else is written by the edge functions.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('esign', 'esign', false, 20971520, array['application/pdf'])
on conflict (id) do nothing;

drop policy if exists "Firms upload PDFs for signing" on storage.objects;
create policy "Firms upload PDFs for signing" on storage.objects for insert
  with check (
    bucket_id = 'esign'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (storage.foldername(name))[2] = 'uploads'
  );

-- AUDIT APPEND -----------------------------------------------------------------
create or replace function public.esign_append_audit(
  p_envelope_id uuid, p_type text, p_recipient_id uuid default null, p_actor_email text default null,
  p_ip text default null, p_ua text default null, p_data jsonb default '{}'::jsonb
) returns public.esign_audit_events
language plpgsql set search_path = public, extensions as $$
declare
  v_seq integer; v_prev text; v_occurred timestamptz := clock_timestamp(); v_hash text;
  v_row public.esign_audit_events;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_envelope_id::text, 11));
  select sequence, hash into v_seq, v_prev from public.esign_audit_events
   where envelope_id = p_envelope_id order by sequence desc limit 1;
  v_seq := coalesce(v_seq, 0) + 1;
  v_hash := encode(digest(
    coalesce(v_prev, '') || E'\n' || v_seq::text || '|' || p_envelope_id::text || '|' || p_type || '|' ||
    coalesce(p_recipient_id::text, '') || '|' || coalesce(p_actor_email, '') || '|' ||
    coalesce(p_ip, '') || '|' || coalesce(p_ua, '') || '|' ||
    to_char(v_occurred at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || coalesce(p_data::text, '{}'),
    'sha256'), 'hex');
  insert into public.esign_audit_events (envelope_id, sequence, type, recipient_id, actor_email, ip_address, user_agent, data, prev_hash, hash, occurred_at)
  values (p_envelope_id, v_seq, p_type, p_recipient_id, p_actor_email, p_ip, p_ua, coalesce(p_data, '{}'::jsonb), v_prev, v_hash, v_occurred)
  returning * into v_row;
  return v_row;
end $$;

-- SIGN (atomic, finish-once) -----------------------------------------------------
-- p_field_values: field id -> value. p_witness_address and p_attestation are
-- recorded on the recipient. Returns { status } where status is the envelope's
-- new status: 'partially_signed', 'awaiting_date' (deed: everyone has signed,
-- now the conveyancer dates it) or 'completed' (ready to seal).
create or replace function public.esign_submit_signature(
  p_recipient_id uuid, p_field_values jsonb, p_witness_address text default null,
  p_attestation text default null, p_ip text default null, p_ua text default null
) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare
  v_env_id uuid; v_env public.esign_envelopes; v_rec public.esign_recipients;
  v_remaining integer; v_new_status text;
begin
  select envelope_id into v_env_id from public.esign_recipients where id = p_recipient_id;
  if v_env_id is null then raise exception 'recipient not found' using errcode = 'no_data_found'; end if;

  select * into v_env from public.esign_envelopes where id = v_env_id for update;
  select * into v_rec from public.esign_recipients where id = p_recipient_id;

  if v_env.status not in ('sent', 'partially_signed') then
    raise exception 'envelope is not open for signing (status %)', v_env.status using errcode = 'check_violation';
  end if;
  if v_rec.role = 'cc' then raise exception 'a copy recipient does not sign' using errcode = 'check_violation'; end if;
  if v_rec.status = 'signed' then raise exception 'already signed' using errcode = 'unique_violation'; end if;
  if v_rec.status not in ('sent', 'viewed') then raise exception 'not this recipient''s turn' using errcode = 'check_violation'; end if;

  -- One-time code: deeds always; standard envelopes when asked. Valid for 30
  -- minutes after it was entered.
  if (v_env.kind = 'hmlr_deed' or v_env.require_code)
     and (v_rec.otp_verified_at is null or v_rec.otp_verified_at < now() - interval '30 minutes') then
    raise exception 'enter the code we texted you before signing' using errcode = 'check_violation';
  end if;

  if v_rec.witness_for_recipient_id is not null and not exists (
    select 1 from public.esign_recipients where id = v_rec.witness_for_recipient_id and status = 'signed') then
    raise exception 'the person you are witnessing has not signed yet' using errcode = 'check_violation';
  end if;

  if v_env.signing_order = 'sequential' and exists (
    select 1 from public.esign_recipients
     where envelope_id = v_env.id and role in ('signer', 'witness') and id <> v_rec.id
       and sign_order < v_rec.sign_order and status <> 'signed') then
    raise exception 'earlier signers have not finished' using errcode = 'check_violation';
  end if;

  if v_rec.role = 'witness' and btrim(coalesce(p_witness_address, '')) = '' then
    raise exception 'a witness must give their address' using errcode = 'check_violation';
  end if;
  if v_env.kind = 'hmlr_deed' and btrim(coalesce(p_attestation, '')) = '' then
    raise exception 'please confirm the witness was with you' using errcode = 'check_violation';
  end if;

  if exists (
    select 1 from public.esign_fields f
     where f.recipient_id = p_recipient_id and f.required and f.type <> 'date_signed'
       and ((f.type = 'checkbox' and coalesce(p_field_values ->> f.id::text, '') not in ('true', '1', 'x'))
         or (f.type <> 'checkbox' and btrim(coalesce(p_field_values ->> f.id::text, '')) = ''))) then
    raise exception 'please complete every required box' using errcode = 'check_violation';
  end if;
  if exists (
    select 1 from public.esign_fields f
     where f.recipient_id = p_recipient_id and p_field_values ? f.id::text
       and length(p_field_values ->> f.id::text) > case when f.type in ('signature', 'initials') then 600000 else 2000 end) then
    raise exception 'a box has too much in it' using errcode = 'check_violation';
  end if;

  update public.esign_fields f
     set value = case when f.type = 'date_signed'
                      then to_char(now() at time zone 'Europe/London', 'FMDD FMMonth YYYY')
                      else p_field_values ->> f.id::text end
   where f.recipient_id = p_recipient_id and (f.type = 'date_signed' or p_field_values ? f.id::text);

  update public.esign_recipients
     set status = 'signed', signed_at = now(),
         witness_address = case when v_rec.role = 'witness' then left(btrim(p_witness_address), 300) else witness_address end,
         attestation = left(nullif(btrim(coalesce(p_attestation, '')), ''), 300)
   where id = p_recipient_id;

  perform public.esign_append_audit(v_env.id, 'signed', p_recipient_id, v_rec.email, p_ip, p_ua,
    jsonb_strip_nulls(jsonb_build_object('name', v_rec.name, 'role', v_rec.role,
      'witness_address', case when v_rec.role = 'witness' then btrim(p_witness_address) end,
      'attestation', nullif(btrim(coalesce(p_attestation, '')), ''))));

  select count(*) into v_remaining from public.esign_recipients
   where envelope_id = v_env.id and role in ('signer', 'witness') and status <> 'signed';

  if v_remaining = 0 then
    v_new_status := case when v_env.kind = 'hmlr_deed' then 'awaiting_date' else 'completed' end;
    update public.esign_envelopes
       set status = v_new_status, updated_at = now(),
           completed_at = case when v_new_status = 'completed' then now() else completed_at end
     where id = v_env.id;
    perform public.esign_append_audit(v_env.id,
      case when v_new_status = 'completed' then 'completed' else 'all_signed' end, null, null, p_ip, p_ua, '{}'::jsonb);
  else
    v_new_status := 'partially_signed';
    update public.esign_envelopes set status = 'partially_signed', updated_at = now()
     where id = v_env.id and status = 'sent';
  end if;

  return jsonb_build_object('status', v_new_status, 'envelope_id', v_env.id);
end $$;

-- DATE THE DEED (atomic, once) -----------------------------------------------------
-- PG82 step 6: a conveyancer dates the deed in the platform after signing.
create or replace function public.esign_date_deed(
  p_envelope_id uuid, p_date_text text, p_by_name text, p_actor_email text,
  p_ip text default null, p_ua text default null
) returns jsonb
language plpgsql set search_path = public, extensions as $$
declare v_env public.esign_envelopes;
begin
  select * into v_env from public.esign_envelopes where id = p_envelope_id for update;
  if v_env.id is null then raise exception 'envelope not found' using errcode = 'no_data_found'; end if;
  if v_env.kind <> 'hmlr_deed' then raise exception 'only deeds are dated this way' using errcode = 'check_violation'; end if;
  if v_env.status <> 'awaiting_date' then
    raise exception 'this deed is not waiting to be dated (status %)', v_env.status using errcode = 'check_violation';
  end if;
  if btrim(coalesce(p_date_text, '')) = '' or btrim(coalesce(p_by_name, '')) = '' then
    raise exception 'give the date and your name' using errcode = 'check_violation';
  end if;
  update public.esign_fields set value = btrim(p_date_text)
   where envelope_id = p_envelope_id and type = 'deed_date';
  update public.esign_envelopes
     set status = 'completed', completed_at = now(), updated_at = now(),
         dated_text = btrim(p_date_text), dated_by_name = left(btrim(p_by_name), 120), dated_at = now()
   where id = p_envelope_id;
  perform public.esign_append_audit(p_envelope_id, 'dated', null, p_actor_email, p_ip, p_ua,
    jsonb_build_object('date', btrim(p_date_text), 'by', btrim(p_by_name)));
  perform public.esign_append_audit(p_envelope_id, 'completed', null, null, p_ip, p_ua, '{}'::jsonb);
  return jsonb_build_object('status', 'completed');
end $$;

revoke all on function public.esign_append_audit(uuid, text, uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.esign_submit_signature(uuid, jsonb, text, text, text, text) from public, anon, authenticated;
revoke all on function public.esign_date_deed(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.esign_append_audit(uuid, text, uuid, text, text, text, jsonb) to service_role;
grant execute on function public.esign_submit_signature(uuid, jsonb, text, text, text, text) to service_role;
grant execute on function public.esign_date_deed(uuid, text, text, text, text, text) to service_role;
