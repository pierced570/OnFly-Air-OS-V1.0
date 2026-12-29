-- OnFly Air OS — migration 0065
-- Room on an FBO for what the desk needs at 2 am: published hours, whether it
-- handles cargo, its website, where the details were read, and who called to
-- confirm them. The app ships a starting list of FBOs read from public web
-- pages; a row is saved here once a person edits, confirms or takes it off.
--
-- Additive only: nullable columns on public.fbos. No rule or grant changes.
-- Safe to run twice.

alter table public.fbos add column if not exists hours text;
alter table public.fbos add column if not exists cargo_handling boolean;
alter table public.fbos add column if not exists website text;
alter table public.fbos add column if not exists web_checked_on date;
alter table public.fbos add column if not exists sources jsonb;
alter table public.fbos add column if not exists confirmed_on date;
alter table public.fbos add column if not exists confirmed_by text;
alter table public.fbos add column if not exists closed_on date;

comment on column public.fbos.cargo_handling is 'True or false when a source says so. Null = nobody has said.';
comment on column public.fbos.web_checked_on is 'The day these details were read from public web pages. Null when staff typed them.';
comment on column public.fbos.confirmed_on is 'The day a person called and checked the details.';
comment on column public.fbos.closed_on is 'Taken off the list. Kept on file, never shown.';

notify pgrst, 'reload schema';
