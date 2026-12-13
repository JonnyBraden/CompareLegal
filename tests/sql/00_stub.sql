-- Minimal stand-ins for what Supabase provides, so the e-signing migration can
-- be tested on plain Postgres:  psql -v ON_ERROR_STOP=1 -f tests/sql/00_stub.sql -f supabase/migrations/20261214000000_esign.sql -f tests/sql/esign.test.sql
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
-- Like Supabase: browser roles get table rights on new public tables by default.
alter default privileges in schema public grant all on tables to anon, authenticated;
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
  email text default '', phone text default '', logo_url text, reg_no text default '', listed boolean default false, sample boolean default false
);
