import { abrirBanco, executarAlvos } from './executar.mjs'
import { alvosLello } from './alvos-lello.mjs'
import { coletarWebware } from './webware.mjs'
import { coletarAcordosWebware } from './webware-acordos.mjs'
import { coletarWebwareNuvem } from './webware-nuvem.mjs'
import { coletarManager } from './manager.mjs'
import { coletarHabitacional } from './habitacional.mjs'
import { coletarOma } from './oma.mjs'

const [portal, selecao, fase] = process.argv.slice(2)
const solicitados = new Set(selecao?.split(',').map(alvo => alvo.trim()).filter(Boolean) ?? [])
const vistos = new Set()
const nomes = { lello: 'Lello', bbz: 'BBZ', manager: 'Manager', graiche: 'Graiche', habitacional: 'Habitacional', oma: 'OMA',
  atipass: 'Atipass', villagua: 'Villágua' }
let falhas = 0
let visitados = 0
let banco

async function gravar(codigo, nome, cotas, acordos, acordosBaixados = []) {
  if (!cotas && !Array.isArray(acordos)) return
  const hora = new Date().toISOString()
  await banco.query('begin')
  try {
    await banco.query('select pg_advisory_xact_lock(hashtext($1))', [codigo])
    const { rows: [anterior] } = await banco.query(
      'select condominio, dados from public.captacoes where codigo_condominio = $1 order by captado_em desc limit 1', [codigo])
    const antes = anterior?.dados ?? {}
    if (fase && cotas?.cotas?.length === 0 && antes.cotas?.length) {
      falhas++
      console.error(codigo, 'cotas', 'vazio divergente; posição anterior preservada')
      cotas = undefined
    }
    if (fase && acordos?.length === 0 && antes.acordos?.length) {
      const chave = ({ unidade, numero }) => JSON.stringify([unidade, numero])
      const baixadosPorChave = new Map(acordosBaixados.map(a => [chave(a), a]))
      const confirmados = antes.acordos.map(a => baixadosPorChave.get(chave(a)))
      if (confirmados.every(Boolean)) {
        acordos = confirmados
        console.info(codigo, 'acordos anteriores com saldo zerado na grade', acordos.length)
      } else {
        falhas++
        console.error(codigo, 'acordos', 'vazio divergente; posição anterior preservada')
        acordos = undefined
      }
    }
    if (!cotas && !Array.isArray(acordos)) {
      await banco.query('rollback')
      return
    }
    const { acordos: ignorarAcordos, unidades: unidadesCotas, contatos, ...dadosCotas } = cotas ?? {}
    const recibos = dadosCotas.cotas ?? antes.cotas ?? []
    const novosAcordos = acordos ?? antes.acordos ?? []
    const dados = {
      ...antes, ...dadosCotas, cotas: recibos,
      unidades: [...new Set([...(unidadesCotas ?? antes.unidades ?? []), ...novosAcordos.map(a => a.unidade)])],
      contatos: contatos ?? antes.contatos ?? [],
      totalCotas: recibos.reduce((s, cota) => s + cota.valores.at(-1), 0),
      acordos: novosAcordos.map(a => {
        if (!a.periodoNegociado || !(a.saldo > 0)) return a
        const { inicio, fim } = a.periodoNegociado
        return { ...a, cotasAbertasNoPeriodo: recibos.filter(c => c.unidade === a.unidade && c.vencimento >= inicio && c.vencimento <= fim)
          .map(({ recibo, vencimento }) => ({ recibo, vencimento })) }
      }),
      cotasCaptadasEm: cotas ? hora : antes.cotasCaptadasEm,
      acordosCaptadosEm: acordos ? hora : antes.acordosCaptadosEm,
      cobertura: [
        cotas ? 'Relatório de cotas atualizado.' : 'Relatório de cotas pendente nesta execução.',
        acordos ? 'Grade de acordos atualizada.' : 'Grade de acordos pendente nesta execução.',
        portal === 'habitacional' ? 'Recibos negociados e referências de garantidora conciliados quando ambos os relatórios estão disponíveis.'
          : 'Coincidências de unidade e período indicam recibos para revisão.',
      ].join(' '),
    }
    await banco.query('insert into public.captacoes (codigo_condominio, condominio, administradora, captado_em, dados) values ($1,$2,$3,$4,$5)',
      [codigo, anterior?.condominio ?? nome, nomes[portal], hora, dados])
    await banco.query('commit')
    console.info(codigo, 'gravado', { cotas: cotas ? recibos.length : null, acordos: acordos?.length ?? null })
  } catch (erro) {
    await banco.query('rollback').catch(() => {})
    throw erro
  }
}

async function visitar(codigo, nome, coletar) {
  if (solicitados.size && !solicitados.has(codigo)) return
  vistos.add(codigo)
  visitados++
  const etapa = async (nomeEtapa, fazer) => {
    if (fase && fase !== 'ambos' && ['cotas','acordos'].includes(nomeEtapa) && nomeEtapa !== fase) return undefined
    try {
      return await fazer()
    } catch (erro) {
      falhas++
      console.error(codigo, nomeEtapa, erro.name === 'TimeoutError' ? 'tempo esgotado' : 'validação ou consulta falhou')
      return undefined
    }
  }
  await etapa('captação ou gravação', async () => {
    const { cotas, acordos, acordosBaixados } = await coletar(etapa)
    await gravar(codigo, nome, cotas, acordos, acordosBaixados)
  })
}

try {
  if (fase && (!['bbz','manager'].includes(portal) || !solicitados.size || !['ambos','cotas','acordos'].includes(fase)))
    throw Error('Retomada fora do escopo.')
  if (!nomes[portal]) throw Error('Portal desconhecido.')
  const segredo = process.env.ESPELHO_PORTAIS_B64
  if (!segredo) throw Error('Segredo dos portais indisponível.')
  const credenciais = JSON.parse(Buffer.from(segredo, 'base64').toString('utf8'))[portal] ?? {}
  const url = process.env.ESPELHO_DATABASE_URL
  if (!url) throw Error('Conexão ausente.')
  if (portal === 'lello') {
    const alvos = solicitados.size
      ? [...new Set([...solicitados].map(id => alvosLello.find(a => a.codigo === id || a.nome === id)).filter(Boolean))]
      : alvosLello
    for (const alvo of alvos) {
      vistos.add(alvo.codigo)
      vistos.add(alvo.nome)
    }
    if (!alvos.length) throw Error('Alvo ausente.')
    for (const a of alvos) {
      const perfil = credenciais[a.perfil]
      const senhaPadrao = a.perfil === 'PADRAO' && process.env.LELLO_PADRAO_SENHA
      const usuarioSafira = a.perfil === 'SAFIRA' && process.env.LELLO_SAFIRA_USUARIO
      const senhaSafira = a.perfil === 'SAFIRA' && process.env.LELLO_SAFIRA_SENHA
      if (Boolean(usuarioSafira) !== Boolean(senhaSafira)) {
        falhas++; console.error(a.codigo, 'credencial dedicada incompleta'); continue
      }
      const usuario = usuarioSafira || perfil?.usuario
      const senha = senhaSafira || senhaPadrao || perfil?.senha
      if (!usuario || !senha) { falhas++; console.error(a.codigo, 'credencial indisponível'); continue }
      const prefixo = a.perfil === 'PADRAO' ? 'AGENTE_LELLO' : 'AGENTE_LELLO_' + a.perfil
      falhas += await executarAlvos([a], { ESPELHO_DATABASE_URL: url, [prefixo + '_USUARIO']: usuario, [prefixo + '_SENHA']: senha })
    }
  } else {
    if (!credenciais.usuario || !credenciais.senha) throw Error('Credencial ausente.')
    banco = await abrirBanco(url)
    if (portal === 'manager') await coletarManager(credenciais, visitar)
    else if (portal === 'habitacional') await coletarHabitacional(credenciais, visitar)
    else if (portal === 'oma') await coletarOma(credenciais, visitar)
    else if (['bbz', 'graiche'].includes(portal)) await coletarWebwareNuvem(portal, credenciais, visitar)
    else {
      const atipass = portal === 'atipass'
      await visitar(portal, atipass ? 'Residencial das Ilhas' : 'Square Guarulhos', async etapa => {
        const cotas = await etapa('cotas', () => coletarWebware(portal, credenciais))
        const acordos = await etapa('acordos', () => coletarAcordosWebware(portal, credenciais))
        return { cotas, acordos }
      })
    }
    if (!visitados) throw Error('Alvo ausente.')
  }
  if ([...solicitados].some(codigo => !vistos.has(codigo))) throw Error('Há códigos fora do escopo.')
} catch {
  falhas++
  console.error(portal ?? 'portal', 'falha na configuração ou autenticação')
} finally {
  await banco?.end()
}
process.exitCode = falhas ? 1 : 0
