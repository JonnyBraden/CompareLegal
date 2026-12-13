-- Premium switch and admin dashboard: only admins see every firm and change
-- the flag; firms can read but never set their own; client docs need Premium.
\set ON_ERROR_STOP 1
insert into auth.users values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com'),
  ('00000000-0000-0000-0000-0000000000f1', 'one@example.com'),
  ('00000000-0000-0000-0000-0000000000f2', 'two@example.com');
insert into public.firms (id, owner, name, nation, town, listed, sample) values
  ('admin-own', '00000000-0000-0000-0000-0000000000a1', 'My firm', 'England', '', false, false),
  ('firm-one', '00000000-0000-0000-0000-0000000000f1', 'One LLP', 'Scotland', 'Glasgow', true, false),
  ('firm-two', '00000000-0000-0000-0000-0000000000f2', 'Two & Co', 'Wales', 'Cardiff', false, false),
  ('sample-x', null, 'Sample', 'England', 'Leeds', true, true);
insert into public.enquiries (firm_id, created_at) values ('firm-one', now()), ('firm-one', now() - interval '60 days'), ('firm-two', now());
insert into public.admins (user_id) values ('00000000-0000-0000-0000-0000000000a1');

create or replace function pg_temp.expect_error(sql text, pattern text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then
    if sqlerrm !~* pattern then raise exception 'expected error like %, got %', pattern, sqlerrm; end if; return;
  end;
  raise exception 'expected error like % from: %', pattern, sql;
end $$;
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false)
$$;

-- A firm owner ---------------------------------------------------------------
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.expect_error($$select * from public.admin_firms()$$, 'Admins only');
select pg_temp.expect_error($$select public.admin_set_premium('firm-one', true)$$, 'Admins only');
select pg_temp.expect_error($$insert into public.firm_tools (firm_id, premium) values ('firm-one', true)$$, 'permission denied');
select pg_temp.expect_error($$select * from public.admins$$, 'permission denied');
select pg_temp.expect_error($$select * from public.premium_log$$, 'permission denied');
do $$ begin if public.is_admin() then raise exception 'firm owner is not an admin'; end if; end $$;
do $$ begin if public.my_firm_is_premium() then raise exception 'not premium yet'; end if; end $$;
-- Free firm cannot store client documents.
select pg_temp.expect_error($$insert into storage.objects (bucket_id, name) values ('client-docs', '00000000-0000-0000-0000-0000000000f1/id.pdf')$$, 'row-level security');

-- The admin --------------------------------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare n int; r record; begin
  if not public.is_admin() then raise exception 'admin should be admin'; end if;
  select count(*) into n from public.admin_firms(); if n <> 4 then raise exception 'expected 4 firms, got %', n; end if;
  select * into r from public.admin_firms() where id = 'firm-one';
  if r.enquiries <> 2 or r.enquiries_30d <> 1 or r.jurisdiction <> 'Scotland' or r.town <> 'Glasgow' or r.premium
     or r.account_email <> 'one@example.com' then raise exception 'bad row %', r; end if;
  select * into r from public.admin_firms() where id = 'firm-two';
  if r.listed or r.enquiries <> 1 or r.jurisdiction <> 'England and Wales' then raise exception 'bad row %', r; end if;
end $$;
select public.admin_set_premium('firm-one', true);
select public.admin_set_premium('firm-two', true);
select public.admin_set_premium('firm-two', false);
select pg_temp.expect_error($$select public.admin_set_premium('sample-x', true)$$, 'Sample firms');
select pg_temp.expect_error($$select public.admin_set_premium('no-such', true)$$, 'No firm');
do $$ begin
  if not (select premium from public.admin_firms() where id = 'firm-one') then raise exception 'firm-one should be premium'; end if;
  if (select premium from public.admin_firms() where id = 'firm-two') then raise exception 'firm-two should be off'; end if;
end $$;
-- Even the admin can't write the table directly: changes go through the function.
select pg_temp.expect_error($$update public.firm_tools set premium = false$$, 'permission denied');

-- Firm one is now Premium --------------------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
do $$ begin
  if not public.my_firm_is_premium() then raise exception 'firm-one should be premium'; end if;
  if (select count(*) from public.firm_tools) <> 1 then raise exception 'owner should see only its own flag'; end if;
end $$;
insert into storage.objects (bucket_id, name) values ('client-docs', '00000000-0000-0000-0000-0000000000f1/id.pdf');
-- ...but only in its own folder.
select pg_temp.expect_error($$insert into storage.objects (bucket_id, name) values ('client-docs', '00000000-0000-0000-0000-0000000000f2/x.pdf')$$, 'row-level security');
select pg_temp.expect_error($$update public.firm_tools set premium = true where firm_id = 'firm-one'$$, 'permission denied');

-- Firm two was switched off again ----------------------------------------------
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f2');
do $$ begin if public.my_firm_is_premium() then raise exception 'firm-two should be off'; end if; end $$;
select pg_temp.expect_error($$insert into storage.objects (bucket_id, name) values ('client-docs', '00000000-0000-0000-0000-0000000000f2/x.pdf')$$, 'row-level security');

-- Signed out -------------------------------------------------------------------
reset role;
set role anon;
select pg_temp.expect_error($$select * from public.admin_firms()$$, 'permission denied');
select pg_temp.expect_error($$select public.admin_set_premium('firm-one', true)$$, 'permission denied');
select pg_temp.expect_error($$select public.is_admin()$$, 'permission denied');
reset role;

do $$ begin if (select count(*) from public.premium_log) <> 3 then raise exception 'expected 3 log rows'; end if; end $$;
select 'premium_admin tests passed' as result;
