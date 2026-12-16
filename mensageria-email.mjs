const dataHora = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo',
})

export function textoEmailCobranca(captura, unidade, cotas, formatarCentavos, modelo) {
  const data = dataHora.format(new Date(captura.captado_em))
  const condominio = captura.condominio
  const total = formatarCentavos(cotas.reduce((soma, cota) => soma + cota.saldo, 0))
  const linhas = cotas.map(cota => '• Vencimento ' + cota.vencimento.split('-').reverse().join('/') + ' – ' + formatarCentavos(cota.saldo))
  const assunto = 'Cotas condominiais em aberto – ' + condominio + ' – Unidade ' + unidade
  const corpo = [
    'Olá,',
    'Na posição de ' + data + ', constavam em aberto as seguintes cotas do condomínio ' + condominio + ', unidade ' + unidade + ':',
    ...linhas,
    'Total na data da consulta: ' + total + '.',
    'Se você já pagou, pode desconsiderar este aviso. Para consultar o valor atualizado ou verificar opções de regularização, responda a este e-mail.',
    'Equipe de cobrança GKLI',
  ].join('\n\n')
  const variaveis = { condominio, unidade, cotas: linhas.join('\n'), total, data }
  const preencher = texto => texto.replace(/\{\{(condominio|unidade|cotas|total|data)\}\}/g, (_, chave) => variaveis[chave])
  return { assunto: preencher(modelo?.assunto || assunto), corpo: preencher(modelo?.corpo || corpo) }
}
