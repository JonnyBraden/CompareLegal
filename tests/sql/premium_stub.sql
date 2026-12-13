-- Minimal stand-ins for what Supabase provides, so migrations can be tested on
-- plain Postgres:
--   psql -v ON_ERROR_STOP=1 -f tests/sql/premium_stub.sql -f supabase/migrations/20261215000000_premium_admin.sql -f tests/sql/premium_admin.test.sql
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create schema if not exists storage;
create table if not exists storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create or replace function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
create table if not exists public.firms (
  id text primary key, owner uuid references auth.users(id), name text not null, nation text not null default 'England',
  town text default '', postcode text default '', email text default '', phone text default '', logo_url text, reg_no text default '',
  listed boolean default false, sample boolean default false, created_at timestamptz default now(), updated_at timestamptz default now()
);
alter table public.firms enable row level security;
create table if not exists public.enquiries (id uuid primary key default gen_random_uuid(), firm_id text references public.firms(id), created_at timestamptz default now());
alter table public.enquiries enable row level security;
-- Supabase grants table rights to these roles by default; RLS does the rest.
grant usage on schema public, auth, storage, extensions to anon, authenticated, service_role;
grant all on all tables in schema public, storage to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
create policy "Owners read own firm" on public.firms for select to authenticated using (owner = (select auth.uid()));
