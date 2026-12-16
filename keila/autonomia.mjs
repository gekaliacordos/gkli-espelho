const normalizar = texto => texto.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim()
const assuntoPermitido = /^(?:re:\s*)?(?:(?:safira|condominio safira)\s*[-–:]\s*(?:consulta de saldo|cotas em aberto|parcelas do acordo|pendencias?)|pendencias? (?:do |condominio )?safira)$/
const pedidoPermitido = /^(?:(?:por favor[,]?\s+)?(?:pode(?:m)? (?:me )?informar|gostaria de (?:saber|consultar)|quero consultar)\s+)?(?:(?:o )?saldo(?: (?:atual|das cotas))?|(?:as )?cotas (?:em aberto|vencidas)|(?:a situacao d[ao]s? )?(?:as )?parcelas (?:do acordo|pagas e pendentes)(?: (?:n[ºo.]?\s*)?\d+)?)(?: (?:da minha unidade|da unidade \d{6}))?$/
const saudacao = /^(?:ola|bom dia|boa tarde|boa noite|obrigad[oa]|agradeco|por favor)$/
const email = item => item?.emailAddress?.address?.trim().toLowerCase()

export function assuntoAutonomo(assunto) {
  return assuntoPermitido.test(normalizar(assunto ?? ''))
}

function autenticado(item, remetente) {
  const resultado = item.internetMessageHeaders.find(h => h.name?.toLowerCase() === 'authentication-results')?.value ?? ''
  const dominio = remetente.split('@')[1]
  return resultado.split(';').some(trecho => /\bdmarc=pass\b/i.test(trecho) &&
    trecho.match(/\bheader\.from=([^\s;]+)/i)?.[1]?.toLowerCase() === dominio)
}

export function pedidoAutonomo(item, pedido) {
  if (!item || item.isDraft !== false || item.hasAttachments !== false ||
      email(item.from) !== pedido.remetente || email(item.sender) !== pedido.remetente ||
      (item.replyTo ?? []).some(destino => email(destino) !== pedido.remetente) ||
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(pedido.remetente) ||
      !/^\d{6}$/.test(pedido.unidade) || item.uniqueBody?.contentType?.toLowerCase() !== 'text' ||
      !assuntoAutonomo(item.subject) || !Array.isArray(item.internetMessageHeaders) || !autenticado(item, pedido.remetente) ||
      item.internetMessageHeaders.some(h => /^(auto-submitted|list-id|precedence)$/i.test(h.name) &&
        !(h.name.toLowerCase() === 'auto-submitted' && h.value?.trim().toLowerCase() === 'no'))) return false
  const corpo = normalizar(item.uniqueBody.content ?? '')
  if (corpo.length > 500 || [...corpo.matchAll(/\bunidade (\d{6})\b/g)].some(([, unidade]) => unidade !== pedido.unidade)) return false
  const frases = corpo.split(/[\r\n!?;.]+/).map(x => x.trim().replace(/,$/, '')).filter(x => x && !saudacao.test(x))
  return frases.length > 0 && frases.length <= 2 && frases.every(x => pedidoPermitido.test(x))
}
