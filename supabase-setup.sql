-- Run once in the project's SQL Editor. Safe to rerun.
begin;
create table if not exists public.webtoon_libraries (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 1 check (revision > 0),
  bookmarks jsonb not null default '[]'::jsonb check (jsonb_typeof(bookmarks) = 'array'),
  site_url text not null default ''
);
alter table public.webtoon_libraries enable row level security;
revoke all on public.webtoon_libraries from anon;
grant select, insert, update on public.webtoon_libraries to authenticated;
drop policy if exists "webtoon own library" on public.webtoon_libraries;
create policy "webtoon own library" on public.webtoon_libraries for all to authenticated
using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('webtoon-covers', 'webtoon-covers', false, 500000, array['image/jpeg'])
on conflict (id) do update set public=false, file_size_limit=500000, allowed_mime_types=array['image/jpeg'];
drop policy if exists "webtoon own cover read" on storage.objects;
drop policy if exists "webtoon own cover insert" on storage.objects;
drop policy if exists "webtoon own cover update" on storage.objects;
create policy "webtoon own cover read" on storage.objects for select to authenticated
using (bucket_id='webtoon-covers' and (storage.foldername(name))[1]=(select auth.uid())::text);
create policy "webtoon own cover insert" on storage.objects for insert to authenticated
with check (bucket_id='webtoon-covers' and (storage.foldername(name))[1]=(select auth.uid())::text);
create policy "webtoon own cover update" on storage.objects for update to authenticated
using (bucket_id='webtoon-covers' and (storage.foldername(name))[1]=(select auth.uid())::text)
with check (bucket_id='webtoon-covers' and (storage.foldername(name))[1]=(select auth.uid())::text);
commit;
