-- Behaviour of the e-signing database functions. Each check raises on failure.
\set ON_ERROR_STOP 1
set search_path = public, extensions;
insert into auth.users values ('00000000-0000-0000-0000-0000000000a1', 'firm@example.com');
insert into firms (id, owner, name) values ('acme-law', '00000000-0000-0000-0000-0000000000a1', 'Acme Law');
insert into firm_tools (firm_id, premium) values ('acme-law', true);

-- A deed: seller (signer) + witness, and the conveyancer's date box.
insert into esign_envelopes (id, firm_id, created_by, kind, title, status)
  values ('10000000-0000-0000-0000-000000000001', 'acme-law', '00000000-0000-0000-0000-0000000000a1', 'hmlr_deed', 'TR1', 'sent');
insert into esign_documents (id, envelope_id, position, title, source_pdf_path)
  values ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 1, 'TR1', 'x/uploads/a.pdf');
insert into esign_recipients (id, envelope_id, name, email, mobile, role, status, sign_order)
  values ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'Sam Seller', 'sam@example.com', '+447700900001', 'signer', 'sent', 1),
         ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', 'Wendy Witness', 'wendy@example.com', '+447700900002', 'witness', 'pending', 2);
update esign_recipients set witness_for_recipient_id = '30000000-0000-0000-0000-000000000001' where id = '30000000-0000-0000-0000-000000000002';
insert into esign_fields (id, envelope_id, document_id, recipient_id, type, page, x, y, w, h)
  values ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', 'signature', 1, 10, 10, 100, 20),
         ('40000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000002', 'signature', 1, 10, 40, 100, 20),
         ('40000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', null, 'deed_date', 1, 10, 70, 100, 20);

create or replace function pg_temp.expect_error(sql text, pattern text) returns void language plpgsql as $$
begin
  execute sql;
  raise exception 'expected an error matching "%" from: %', pattern, sql;
exception when others then
  if sqlerrm like 'expected an error%' then raise; end if;
  if sqlerrm !~* pattern then raise exception 'wrong error: "%" (wanted "%")', sqlerrm, pattern; end if;
end $$;

-- A deed_date box must have no recipient, and other boxes must have one.
select pg_temp.expect_error($$insert into esign_fields (envelope_id, document_id, recipient_id, type, page, x, y, w, h) values ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', null, 'signature', 1, 1, 1, 1, 1)$$, 'esign_fields_owner');

-- No signing without a verified texted code.
select pg_temp.expect_error($$select esign_submit_signature('30000000-0000-0000-0000-000000000001', '{"40000000-0000-0000-0000-000000000001":"Sam"}', null, 'witness present')$$, 'code we texted');
-- An old verification (over 30 minutes) doesn't count.
update esign_recipients set otp_verified_at = now() - interval '31 minutes' where id = '30000000-0000-0000-0000-000000000001';
select pg_temp.expect_error($$select esign_submit_signature('30000000-0000-0000-0000-000000000001', '{"40000000-0000-0000-0000-000000000001":"Sam"}', null, 'witness present')$$, 'code we texted');
update esign_recipients set otp_verified_at = now() where id = '30000000-0000-0000-0000-000000000001';
-- Deed signatories must confirm the witness is present.
select pg_temp.expect_error($$select esign_submit_signature('30000000-0000-0000-0000-000000000001', '{"40000000-0000-0000-0000-000000000001":"Sam"}', null, '')$$, 'witness was with you');
-- Required boxes.
select pg_temp.expect_error($$select esign_submit_signature('30000000-0000-0000-0000-000000000001', '{}', null, 'witness present')$$, 'every required box');
-- The witness can't go first.
update esign_recipients set otp_verified_at = now(), status = 'sent' where id = '30000000-0000-0000-0000-000000000002';
select pg_temp.expect_error($$select esign_submit_signature('30000000-0000-0000-0000-000000000002', '{"40000000-0000-0000-0000-000000000002":"Wendy"}', '1 High St', 'present')$$, 'has not signed yet');
update esign_recipients set status = 'pending' where id = '30000000-0000-0000-0000-000000000002';

do $$ declare r jsonb; begin
  r := esign_submit_signature('30000000-0000-0000-0000-000000000001', '{"40000000-0000-0000-0000-000000000001":"Sam Seller"}', null, 'I signed with my witness, Wendy Witness, physically present');
  if r->>'status' <> 'partially_signed' then raise exception 'after signer: %', r; end if;
end $$;
select pg_temp.expect_error($$select esign_submit_signature('30000000-0000-0000-0000-000000000001', '{"40000000-0000-0000-0000-000000000001":"Sam"}', null, 'x')$$, 'already signed');

update esign_recipients set status = 'sent' where id = '30000000-0000-0000-0000-000000000002';
-- A witness must give an address.
select pg_temp.expect_error($$select esign_submit_signature('30000000-0000-0000-0000-000000000002', '{"40000000-0000-0000-0000-000000000002":"Wendy"}', '  ', 'present')$$, 'address');
do $$ declare r jsonb; begin
  r := esign_submit_signature('30000000-0000-0000-0000-000000000002', '{"40000000-0000-0000-0000-000000000002":"Wendy Witness"}', '1 High Street, Leeds', 'I was physically present when Sam Seller signed');
  if r->>'status' <> 'awaiting_date' then raise exception 'after witness: %', r; end if;
end $$;
do $$ begin
  if (select status from esign_envelopes where id = '10000000-0000-0000-0000-000000000001') <> 'awaiting_date' then raise exception 'deed should await dating'; end if;
  if (select witness_address from esign_recipients where id = '30000000-0000-0000-0000-000000000002') <> '1 High Street, Leeds' then raise exception 'address not saved'; end if;
end $$;

-- Dating: needs a date and a name, then completes once.
select pg_temp.expect_error($$select esign_date_deed('10000000-0000-0000-0000-000000000001', '', 'Jo Conveyancer', 'firm@example.com')$$, 'date and your name');
do $$ begin perform esign_date_deed('10000000-0000-0000-0000-000000000001', '14 December 2026', 'Jo Conveyancer', 'firm@example.com'); end $$;
select pg_temp.expect_error($$select esign_date_deed('10000000-0000-0000-0000-000000000001', '15 December 2026', 'Jo', 'firm@example.com')$$, 'not waiting to be dated');
do $$ begin
  if (select value from esign_fields where id = '40000000-0000-0000-0000-000000000003') <> '14 December 2026' then raise exception 'date not stamped'; end if;
  if (select status from esign_envelopes where id = '10000000-0000-0000-0000-000000000001') <> 'completed' then raise exception 'not completed'; end if;
end $$;

-- The audit chain links up and every hash recomputes.
do $$ declare e record; prev text := null; n int := 0; h text; begin
  for e in select * from esign_audit_events where envelope_id = '10000000-0000-0000-0000-000000000001' order by sequence loop
    n := n + 1;
    if e.sequence <> n then raise exception 'gap in chain at %', n; end if;
    if e.prev_hash is distinct from prev then raise exception 'broken link at %', n; end if;
    h := encode(digest(coalesce(prev, '') || E'\n' || e.sequence::text || '|' || e.envelope_id::text || '|' || e.type || '|' ||
      coalesce(e.recipient_id::text, '') || '|' || coalesce(e.actor_email, '') || '|' || coalesce(e.ip_address, '') || '|' || coalesce(e.user_agent, '') || '|' ||
      to_char(e.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || e.data::text, 'sha256'), 'hex');
    if h <> e.hash then raise exception 'hash mismatch at %', n; end if;
    prev := e.hash;
  end loop;
  if n < 5 then raise exception 'expected at least 5 events, got %', n; end if;
end $$;

-- A standard envelope with no code completes straight away.
insert into esign_envelopes (id, firm_id, created_by, kind, title, status) values ('10000000-0000-0000-0000-000000000002', 'acme-law', '00000000-0000-0000-0000-0000000000a1', 'standard', 'Client care letter', 'sent');
insert into esign_documents (id, envelope_id, position, title, source_pdf_path) values ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 1, 'Letter', 'x/uploads/b.pdf');
insert into esign_recipients (id, envelope_id, name, email, role, status) values ('30000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000002', 'Cara Client', 'cara@example.com', 'signer', 'viewed');
insert into esign_fields (id, envelope_id, document_id, recipient_id, type, page, x, y, w, h) values
  ('40000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000003', 'signature', 1, 1, 1, 50, 20),
  ('40000000-0000-0000-0000-000000000005', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000003', 'date_signed', 1, 1, 30, 50, 20);
do $$ declare r jsonb; begin
  r := esign_submit_signature('30000000-0000-0000-0000-000000000003', '{"40000000-0000-0000-0000-000000000004":"Cara", "40000000-0000-0000-0000-000000000005":"1 Jan 1999"}');
  if r->>'status' <> 'completed' then raise exception 'standard: %', r; end if;
  if (select value from esign_fields where id = '40000000-0000-0000-0000-000000000005') = '1 Jan 1999' then raise exception 'date signed must be the server date'; end if;
end $$;

-- Firms can't switch e-signing on for themselves, or call the functions.
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.expect_error($$update firm_tools set premium = true$$, 'permission denied');
select pg_temp.expect_error($$select esign_date_deed('10000000-0000-0000-0000-000000000001', 'x', 'y', 'z')$$, 'permission denied');
select pg_temp.expect_error($$select * from esign_envelopes$$, 'permission denied');
reset role;
\echo 'esign SQL tests passed'
