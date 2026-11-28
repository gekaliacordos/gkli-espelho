const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const dataLocal = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' })

export function precisaPortal(base, agora) {
  return !!base?.captadoEm && !base.revisao &&
    Date.parse(agora) - Date.parse(base.captadoEm) > 7 * 24 * 60 * 60 * 1000
}

function indexar(cotas, hoje) {
  const itens = new Map()
  for (const c of cotas) {
    const saldo = c.valores?.at(-1)
    if (!/^\d+$/.test(c.recibo) || !/^\d{4}-\d{2}-\d{2}$/.test(c.vencimento) ||
        !Number.isSafeInteger(saldo) || saldo < 0 || itens.has(c.recibo) ||
        c.acordoOrigem || c.judicial || c.marcacaoOrigem) throw Error('cotas_exigem_revisao')
    if (saldo && c.vencimento < hoje) itens.set(c.recibo, { ...c, saldo })
  }
  return itens
}

export function prepararSaldo(base, portal, instante, motivoPortal = 'Portal administrativo não consultado.') {
  if (!base?.captadoEm || base.revisao) return { motivo: 'Conferência administrativa necessária antes do rascunho.' }
  const hoje = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Sao_Paulo'}).format(new Date(instante))
  try {
    const cotas = indexar(base.cotas, hoje)
    if (portal) {
      const fonte = indexar(portal.cotas, hoje)
      if (fonte.size !== cotas.size || [...cotas].some(([recibo, c]) =>
        fonte.get(recibo)?.vencimento !== c.vencimento || fonte.get(recibo)?.saldo !== c.saldo)) {
        return { motivo: 'Divergência entre a base e a Lello. Conferir os recibos, vencimentos e valores.' }
      }
    }
    const data = dataLocal.format(new Date(base.captadoEm))
    const linhas = [...cotas.values()].map(c => 'Recibo ' + c.recibo + ' · Vencimento ' +
      c.vencimento.split('-').reverse().join('/') + ' · ' + moeda.format(c.saldo / 100))
    const introducao = 'Olá! Na posição registrada em ' + data + ', '
    return { motivo: portal ? 'Cotas conciliadas com o portal administrativo da Lello.' : motivoPortal,
      rascunho: introducao + (linhas.length ? 'constam as seguintes cotas vencidas:\n\n' + linhas.join('\n')
        : 'não constam cotas vencidas na base consultada.') }
  } catch {
    return { motivo: 'Dados das cotas exigem conferência antes do rascunho.' }
  }
}
