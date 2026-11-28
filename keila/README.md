# Piloto Keila · GEKALI / Safira

O Espelhar lê uma página delta por execução na caixa da Keila. Cada mensagem elegível gera um registro idempotente por ID imutável. Mensagens de pendência, saldo ou cotas com remetente associado a uma única unidade do Safira entram na fila de processamento. O rascunho registra cotas vencidas em aberto e parcelas pagas e pendentes de acordos em andamento ou em atraso. Mensagens fora desse recorte operacional ficam em revisão se identificadas pelo assunto Safira. O rascunho é informativo, usa o Espelhar e concilia cotas e parcelas com o portal administrativo da Lello apenas quando a captação tiver mais de sete dias. Divergências, dados incompletos e falta de acesso ficam para conferência manual. O piloto não tem fila de saída nem transporte.

## Homologação

1. Aplique `supabase/keila-safira.sql` e depois `supabase/keila-safira-base.sql` no ambiente de homologação do Espelhar. Provisione um login dedicado, com participação em `keila_safira_worker`, e use conexão direta ou pool em modo sessão para a trava do worker. Cadastre em `espelho_privado.keila_safira_contatos` somente vínculos verificados de e-mail e unidade do Safira.
2. Configure o ambiente `keila-safira` no GitHub. Grave os segredos `KEILA_DATABASE_URL`, `KEILA_GRAPH_CLIENT_SECRET`, `LELLO_SAFIRA_USUARIO` e `LELLO_SAFIRA_SENHA` no ambiente. Defina as variáveis do repositório `KEILA_GRAPH_TENANT_ID`, `KEILA_GRAPH_CLIENT_ID` e `KEILA_GRAPH_DESDE` (instante ISO 8601).
3. A agenda roda a cada meia hora na branch padrão. O marco inicial padrão é o da ativação do piloto. O teste manual **Conferir agora as mensagens novas da fila automática** usa o mesmo cursor da agenda. As variáveis de repositório `KEILA_GRAPH_ATIVO=false` e `KEILA_PROCESSAMENTO_ATIVO=false` pausam as etapas. A conciliação usa os segredos específicos do Safira ou o perfil Safira do acesso já configurado para a captação. Use `KEILA_PORTAL_ATIVO=false` para pausar essa consulta.
4. Abra **Keila** com uma conta administradora. Confira o vínculo, a trilha da consulta e o rascunho. Retorne à sessão para recarregar a fila. Um cursor recusado ou expirado preserva o checkpoint para análise operacional.

Teste local: `node --test keila/*.test.mjs`.
