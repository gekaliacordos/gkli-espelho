# Piloto Keila · GEKALI / Safira

O Espelhar lê uma página delta por execução na caixa da Keila. Cada mensagem elegível gera um registro idempotente por ID imutável. Consultas simples de saldo ou cotas com remetente associado a uma única unidade do Safira entram na fila de processamento. Mensagens fora desse recorte operacional ficam em revisão se identificadas pelo assunto Safira. O rascunho é informativo, usa o Espelhar e concilia com o portal administrativo da Lello quando houver acesso e a captação tiver mais de sete dias. O piloto não tem fila de saída nem transporte.

## Homologação

1. Aplique `supabase/keila-safira.sql` e depois `supabase/keila-safira-base.sql` no ambiente de homologação do Espelhar. Provisione um login dedicado, com participação em `keila_safira_worker`, e use conexão direta ou pool em modo sessão para a trava do worker. Cadastre em `espelho_privado.keila_safira_contatos` somente vínculos verificados de e-mail e unidade do Safira.
2. Configure o ambiente `keila-safira` no GitHub. Grave os segredos `KEILA_DATABASE_URL`, `KEILA_GRAPH_CLIENT_SECRET`, `LELLO_SAFIRA_USUARIO` e `LELLO_SAFIRA_SENHA` no ambiente. Defina as variáveis do repositório `KEILA_GRAPH_TENANT_ID`, `KEILA_GRAPH_CLIENT_ID` e `KEILA_GRAPH_DESDE` (instante ISO 8601).
3. Antes de habilitar a leitura, valide com a TI que a credencial Graph de leitura acessa a caixa Keila e recebe recusa na caixa de controle autorizada. Comece com as variáveis do repositório `KEILA_GRAPH_ATIVO` e `KEILA_PROCESSAMENTO_ATIVO` desligadas. Com credenciais da Lello, a conciliação de posições antigas fica habilitada por padrão. Use `KEILA_PORTAL_ATIVO=false` para pausá-la. Para homologar, habilite as etapas em sequência e execute `Keila Safira` por disparo manual. Na branch padrão, a agenda roda a cada meia hora quando habilitada.
4. Abra **Keila** com uma conta administradora. Confira o vínculo, a trilha da consulta e o rascunho. Retorne à sessão para recarregar a fila. Um cursor recusado ou expirado preserva o checkpoint para análise operacional.

Teste local: `node --test keila/*.test.mjs`.
