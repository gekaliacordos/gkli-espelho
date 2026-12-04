create policy coletores_runner_ler_palacio_das_aguas
  on public.captacoes
  for select
  to gkli_coletores_runner
  using (administradora = 'Manager' and codigo_condominio = 'manager-2283');

create policy coletores_runner_inserir_palacio_das_aguas
  on public.captacoes
  for insert
  to gkli_coletores_runner
  with check (administradora = 'Manager' and codigo_condominio = 'manager-2283');
