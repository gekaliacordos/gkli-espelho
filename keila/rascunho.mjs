const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const dataLocal = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' })

export function precisaPortal(base, agora) {
  return !!base?.captadoEm &&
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

function resumirAcordos(acordos, hoje) {
  if (!Array.isArray(acordos)) throw Error('acordos_indisponiveis')
  const mapa = new Map()
  for (const acordo of acordos) {
    const { numero, tipo, situacao, parcelas, pago, saldo, total, cotas } = acordo
    if (!/^\d+$/.test(numero) || mapa.has(numero) || !['Em Andamento', 'Atrasado'].includes(situacao) ||
        !/^(amig[aá]vel|extrajudicial)$/i.test(tipo ?? '') || !Array.isArray(parcelas) || !parcelas.length)
      throw Error('acordo_exige_revisao')
    const linhas = []
    const numeros = new Set()
    let baixado = 0
    let pendente = 0
    for (const p of [...parcelas].sort((a, b) => a.numero - b.numero)) {
      const paga = /^(paga|pago|quitada|quitado|baixada|baixado|contabilizado|contabilizada|liquidada|liquidado)$/i.test(p.situacao)
      const aberta = /^(pendente|em aberto|a vencer|vencida|vencido)$/i.test(p.situacao)
      if (!Number.isSafeInteger(p.numero) || p.numero < 1 || numeros.has(p.numero) ||
          !Number.isSafeInteger(p.valor) || p.valor <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(p.vencimento) ||
          (paga ? !/^\d{4}-\d{2}-\d{2}$/.test(p.pagamento) || p.pagamento > hoje : !aberta || p.pagamento != null))
        throw Error('parcela_exige_revisao')
      numeros.add(p.numero)
      if (paga) baixado += p.valor
      else pendente += p.valor
      linhas.push({ numero: p.numero, valor: p.valor, vencimento: p.vencimento, pagamento: p.pagamento ?? null })
    }
    if (baixado !== pago || pendente !== saldo || baixado + pendente !== total) throw Error('totais_exigem_revisao')
    mapa.set(numero, { linhas, situacao, recibos: (cotas ?? []).map(c => c.recibo) })
  }
  return mapa
}

export function prepararPendencia(base, portal, instante) {
  if (!base?.captadoEm) return { motivo: 'Posição da unidade indisponível. Conferir antes de responder.' }
  if (base.revisao) return { motivo: 'Há cotas com conciliação pendente. Conferir antes de responder.' }
  if (precisaPortal(base, instante) && !portal) return { motivo: 'Dados do Reflex com mais de sete dias. Conferir a Lello antes de responder.' }
  const hoje = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date(instante))
  try {
    const acordos = resumirAcordos(base.acordos, hoje)
    const cotas = indexar(base.cotas, hoje)
    for (const { recibos } of acordos.values()) {
      if (recibos.some(recibo => cotas.has(recibo))) return { motivo: 'Há recibos em cotas abertas e em acordo. Conferir antes de responder.' }
    }
    if (portal) {
      const atuais = resumirAcordos(portal.acordos, hoje)
      const portalCotas = indexar(portal.cotas, hoje)
      if (atuais.size !== acordos.size || [...acordos].some(([numero, item]) =>
        atuais.get(numero)?.situacao !== item.situacao ||
        JSON.stringify(atuais.get(numero)?.linhas) !== JSON.stringify(item.linhas)) ||
        portalCotas.size !== cotas.size || [...cotas].some(([recibo, cota]) =>
          portalCotas.get(recibo)?.vencimento !== cota.vencimento || portalCotas.get(recibo)?.saldo !== cota.saldo))
        return { motivo: 'Divergência entre o Reflex e a Lello. Conferir as cotas e parcelas antes de responder.' }
    }
    const formatar = data => data.split('-').reverse().join('/')
    const data = dataLocal.format(new Date(portal?.consultadoEm ?? base.captadoEm))
    const secoes = ['Olá! Conferimos a posição da sua unidade no Condomínio Safira em ' + data + '.']
    secoes.push(cotas.size ? 'Cotas em aberto:\n' + [...cotas.values()].map(c =>
      'Recibo ' + c.recibo + ' · Vencimento ' + formatar(c.vencimento) + ' · ' + moeda.format(c.saldo / 100)).join('\n') :
      'Não constam cotas em aberto nessa posição.')
    if (!acordos.size) secoes.push('Não constam acordos em andamento nessa posição.')
    for (const [numero, acordo] of acordos) {
      secoes.push('Acordo nº ' + numero + (acordo.situacao === 'Atrasado' ? ' em atraso:\n' : ' em andamento:\n') + acordo.linhas.map(p =>
        'Parcela ' + p.numero + ' · ' + moeda.format(p.valor / 100) + ' · ' +
        (p.pagamento ? 'Paga em ' + formatar(p.pagamento) : 'Pendente · Vencimento ' + formatar(p.vencimento))).join('\n'))
    }
    return { motivo: portal ? 'Cotas e parcelas conciliadas com a Lello.' : 'Cotas e parcelas conferidas no Reflex.',
      rascunho: secoes.join('\n\n') }
  } catch {
    return { motivo: 'Há dados de cotas ou parcelas que exigem conferência manual.' }
  }
}
