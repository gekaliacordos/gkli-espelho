begin;
create table public.keila_safira_atendimentos (
  mensagem_id text primary key,
  recebido_em timestamptz not null,
  remetente text not null,
  assunto text not null,
  unidade text check (unidade ~ '^[0-9]{6}$'),
  estado text not null check (estado in ('coleta', 'revisao')),
  solicitado text not null,
  consultado_em timestamptz,
  evidencia jsonb,
  rascunho text
);
alter table public.keila_safira_atendimentos enable row level security;
revoke all on public.keila_safira_atendimentos from public, anon, authenticated;
grant select on public.keila_safira_atendimentos to authenticated;
create policy keila_safira_admin on public.keila_safira_atendimentos
  for select to authenticated using ((select espelho_privado.admin()));

create table espelho_privado.keila_safira_cursor (
  piloto boolean primary key check (piloto),
  desde timestamptz not null,
  url text not null
);
create table espelho_privado.keila_safira_contatos (
  email text not null check (email = lower(btrim(email))),
  unidade text not null check (unidade ~ '^[0-9]{6}$'),
  primary key (email, unidade)
);
alter table espelho_privado.keila_safira_cursor enable row level security;
alter table espelho_privado.keila_safira_contatos enable row level security;
revoke all on espelho_privado.keila_safira_cursor, espelho_privado.keila_safira_contatos from public, anon, authenticated;
create role keila_safira_worker nologin;
grant usage on schema public, espelho_privado to keila_safira_worker;
grant select, insert, update on public.keila_safira_atendimentos to keila_safira_worker;
grant select, insert, update on espelho_privado.keila_safira_cursor to keila_safira_worker;
grant select on espelho_privado.keila_safira_contatos to keila_safira_worker;
create policy keila_safira_processar on public.keila_safira_atendimentos
  for all to keila_safira_worker using (true) with check (true);
create policy keila_safira_checkpoint on espelho_privado.keila_safira_cursor
  for all to keila_safira_worker using (true) with check (true);
create policy keila_safira_vinculo on espelho_privado.keila_safira_contatos
  for select to keila_safira_worker using (true);
commit;
