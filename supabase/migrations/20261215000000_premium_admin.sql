-- Premium switch and admin dashboard.
--
-- One flag, firm_tools.premium, unlocks every Premium tool for a firm: Matter
-- Pack, Client Intake, Stage Tracker and e-signing. Firms can read their own
-- flag but never write it (firm owners can edit their own firms row, which is
-- why the flag lives here). Only an admin, through admin_set_premium(), or the
-- service role (a future Stripe webhook) can change it.
--
-- Admins are listed in public.admins. Add one by hand in the SQL editor:
--   insert into public.admins (user_id) select id from auth.users where email = '<your sign-in email>';
--
-- Works whether or not the e-signing migration (20261214000000_esign.sql) has
-- run first, and is safe to run more than once.

-- PREMIUM FLAG -------------------------------------------------------------------
create table if not exists public.firm_tools (
  firm_id text primary key references public.firms(id) on delete cascade,
  premium boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.firm_tools add column if not exists premium boolean not null default false;
alter table public.firm_tools add column if not exists updated_at timestamptz not null default now();
alter table public.firm_tools add column if not exists changed_by uuid;

-- An early draft of e-signing used firm_tools.esign. Carry any "on" over.
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'firm_tools' and column_name = 'esign') then
    execute 'update public.firm_tools set premium = true where esign and not premium';
  end if;
end $$;

alter table public.firm_tools enable row level security;
drop policy if exists "Owners read own tools" on public.firm_tools;
create policy "Owners read own tools" on public.firm_tools for select to authenticated
  using (exists (select 1 from public.firms f where f.id = firm_tools.firm_id and f.owner = (select auth.uid())));
-- No insert, update or delete policy, and no table grants either.
revoke insert, update, delete, truncate on public.firm_tools from anon, authenticated;

-- Every change to the flag, for the record.
create table if not exists public.premium_log (
  id bigint generated always as identity primary key,
  firm_id text not null references public.firms(id) on delete cascade,
  premium boolean not null,
  changed_by uuid,
  changed_at timestamptz not null default now()
);
alter table public.premium_log enable row level security;
revoke all on public.premium_log from anon, authenticated;

-- The signed-in user's own firm is Premium (used by storage policies and the app).
create or replace function public.my_firm_is_premium() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select t.premium from public.firms f join public.firm_tools t on t.firm_id = f.id
    where f.owner = (select auth.uid()) and not f.sample
    limit 1), false)
$$;
revoke all on function public.my_firm_is_premium() from public, anon;
grant execute on function public.my_firm_is_premium() to authenticated;

-- ADMINS -------------------------------------------------------------------------
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.admins enable row level security;
revoke all on public.admins from anon, authenticated;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where user_id = (select auth.uid()))
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Every firm (listed or not), where it is, its enquiries and whether it's Premium.
drop function if exists public.admin_firms();
create function public.admin_firms()
returns table (
  id text, name text, town text, postcode text, nation text, jurisdiction text,
  listed boolean, sample boolean, account_email text, created_at timestamptz, updated_at timestamptz,
  enquiries bigint, enquiries_30d bigint, last_enquiry timestamptz,
  premium boolean, premium_changed_at timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  return query
    select f.id, f.name, f.town, f.postcode, f.nation,
      case f.nation when 'Scotland' then 'Scotland' when 'Northern Ireland' then 'Northern Ireland' else 'England and Wales' end,
      f.listed, f.sample, u.email::text, f.created_at, f.updated_at,
      coalesce(e.total, 0), coalesce(e.recent, 0), e.last_at,
      coalesce(t.premium, false), t.updated_at
    from public.firms f
    left join auth.users u on u.id = f.owner
    left join public.firm_tools t on t.firm_id = f.id
    left join lateral (
      select count(*) as total,
             count(*) filter (where q.created_at > now() - interval '30 days') as recent,
             max(q.created_at) as last_at
      from public.enquiries q where q.firm_id = f.id
    ) e on true
    order by f.sample, f.name;
end $$;
revoke all on function public.admin_firms() from public, anon;
grant execute on function public.admin_firms() to authenticated;

-- Switch Premium on or off for one firm.
create or replace function public.admin_set_premium(p_firm_id text, p_premium boolean) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare is_sample boolean;
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  select f.sample into is_sample from public.firms f where f.id = p_firm_id;
  if not found then raise exception 'No firm %', p_firm_id using errcode = 'P0002'; end if;
  if is_sample and p_premium then raise exception 'Sample firms cannot be Premium' using errcode = '22023'; end if;
  insert into public.firm_tools as t (firm_id, premium, updated_at, changed_by)
    values (p_firm_id, p_premium, now(), (select auth.uid()))
    on conflict (firm_id) do update set premium = excluded.premium, updated_at = now(), changed_by = excluded.changed_by;
  insert into public.premium_log (firm_id, premium, changed_by) values (p_firm_id, p_premium, (select auth.uid()));
  return p_premium;
end $$;
revoke all on function public.admin_set_premium(text, boolean) from public, anon;
grant execute on function public.admin_set_premium(text, boolean) to authenticated;

-- CLIENT INTAKE DOCUMENTS ------------------------------------------------------
-- Private bucket. A Premium firm can upload, read and delete files only in its
-- own folder (<user id>/...). Nobody else, and no non-Premium firm, can.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('client-docs', 'client-docs', false, 10485760,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do update set public = false;

drop policy if exists "Premium firms upload client docs" on storage.objects;
create policy "Premium firms upload client docs" on storage.objects for insert to authenticated
  with check (bucket_id = 'client-docs' and (storage.foldername(name))[1] = (select auth.uid())::text
              and (select public.my_firm_is_premium()));
drop policy if exists "Premium firms read client docs" on storage.objects;
create policy "Premium firms read client docs" on storage.objects for select to authenticated
  using (bucket_id = 'client-docs' and (storage.foldername(name))[1] = (select auth.uid())::text
         and (select public.my_firm_is_premium()));
drop policy if exists "Premium firms delete client docs" on storage.objects;
create policy "Premium firms delete client docs" on storage.objects for delete to authenticated
  using (bucket_id = 'client-docs' and (storage.foldername(name))[1] = (select auth.uid())::text
         and (select public.my_firm_is_premium()));
