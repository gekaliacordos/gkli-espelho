import { abrirBanco, executarAlvos } from './executar.mjs'
import { alvosLello } from './alvos-lello.mjs'
import { coletarWebware } from './webware.mjs'
import { coletarAcordosWebware } from './webware-acordos.mjs'
import { coletarWebwareNuvem } from './webware-nuvem.mjs'
import { coletarManager } from './manager.mjs'
import { coletarHabitacional } from './habitacional.mjs'
import { coletarOma } from './oma.mjs'
import { chromium } from 'playwright'

const [portal, selecao, fase] = process.argv.slice(2)
const solicitados = new Set(selecao?.split(',').map(alvo => alvo.trim()).filter(Boolean) ?? [])
const vistos = new Set()

if (portal === 'bbz' && solicitados.size === 1 && solicitados.has('bbz-1880')) {
  const webware = new Set(['https://servc9.webware.com.br', 'https://servc9-1.webware.com.br'])
  const atentum = 'https://atentum-s9.webware.com.br'
  const tituloParque = valor => /^(?:CONDOMINIO|COND)?OPARQUE(?:TORRE(?:DO)?CIPO)?$/.test(
    String(valor ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toUpperCase().replace(/[^A-Z0-9]/g, ''),
  )
  const possuiAcesso = item => item && typeof item.usuario === 'string' && !!item.usuario.trim()
    && typeof item.senha === 'string' && !!item.senha
  const perfisDaConta = (item, nivel = 0) => {
    if (!item || typeof item !== 'object' || nivel > 2) return []
    return [
      ...(possuiAcesso(item) ? [item] : []),
      ...Object.values(item).flatMap(filho => typeof filho === 'object' ? perfisDaConta(filho, nivel + 1) : []),
    ]
  }
  const config = JSON.parse(Buffer.from(process.env.ESPELHO_PORTAIS_B64 ?? '', 'base64').toString('utf8'))
  const perfis = Object.entries(config)
    .filter(([chave]) => /bbz|parque|cipo/i.test(chave)).flatMap(([, item]) => perfisDaConta(item))
  const distintos = perfis.filter((p, i) => perfis.findIndex(outro => outro.usuario === p.usuario && outro.senha === p.senha) === i)
  console.info('Parque BBZ - perfis configurados:', distintos.length)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    for (const perfil of distintos.slice(0, 3)) {
      const aba = await browser.newPage()
      aba.setDefaultTimeout(18_000)
      try {
        await aba.goto('https://servc9-1.webware.com.br/bin/administradora/default.asp?adm=52207487', { waitUntil: 'domcontentloaded' })
        if (!webware.has(new URL(aba.url()).origin)) throw Error('Origem inválida.')
        await aba.locator('input[name=mem]:visible').fill(perfil.usuario)
        await aba.locator('input[name=pass]:visible').fill(perfil.senha)
        await aba.getByRole('button', { name: /^Entrar$/i }).click()
        await aba.locator('.card').getByText('Acessar', { exact: true }).first().waitFor()
        if (!webware.has(new URL(aba.url()).origin)) throw Error('Carteira fora da origem.')
        const cartoes = aba.locator('.card')
        const ler = () => cartoes.evaluateAll(itens => itens.map(item => ({
          titulo: item.querySelector('.txt-titulo')?.textContent.trim(),
          codigo: [...item.querySelectorAll('[onclick]')].map(el =>
            el.getAttribute('onclick')?.match(/AcessarVinculo\(['"](\d+)['"]/)?.[1]).find(Boolean),
        })))
        const antes = await ler()
        const filtro = aba.getByPlaceholder(/Pesquisar Condom[ií]nio|Type in a name/i).first()
        if (await filtro.isVisible()) {
          await filtro.fill('PARQUE')
          await cartoes.getByText(/\bO PARQUE\b|TORRE (?:DO )?CIP[ÓO]/i).first().waitFor({ timeout: 5000 }).catch(() => {})
        }
        const resultado = [...antes, ...await ler()]
        console.info('Parque BBZ - carteira:', JSON.stringify({
          cartões: antes.length,
          título: resultado.some(a => tituloParque(a.titulo)),
          código: resultado.some(a => Number(a.codigo) === 1880),
          coincide: resultado.some(a => tituloParque(a.titulo) && Number(a.codigo) === 1880),
        }))
      } catch {
        console.info('Parque BBZ - carteira não abriu neste perfil')
      } finally {
        await aba.close()
      }
    }
    const perfilAtentum = config.manager
    if (possuiAcesso(perfilAtentum) && perfilAtentum.usuario.trim().toLowerCase() === 'mng') {
      const aba = await browser.newPage()
      aba.setDefaultTimeout(22_000)
      try {
        await aba.goto('https://www.manageradm.com.br/atentum/', { waitUntil: 'domcontentloaded' })
        if (new URL(aba.url()).origin !== 'https://www.manageradm.com.br') throw Error('Login fora da origem.')
        await aba.locator('input[type=text]:visible').first().fill(perfilAtentum.usuario)
        await aba.locator('input[type=password]:visible').first().fill(perfilAtentum.senha)
        await aba.getByRole('button', { name: /^Entrar$/i }).click()
        await aba.waitForURL(u => u.origin === atentum)
        const seletor = aba.frameLocator('frame[src*="aaCliente"]').locator('input[name=c]').first()
        let cliente = aba.frames().find(f => f.url().startsWith(atentum + '/bin/atentum/aaCliente'))
        if (!cliente) {
          await seletor.waitFor()
          cliente = aba.frames().find(f => f.url().startsWith(atentum + '/bin/atentum/aaCliente'))
        }
        if (!cliente) throw Error('Consulta de cliente indisponível.')
        await cliente.locator('input[name=c]').first().fill('1880')
        await cliente.locator('input[name=acao][type=submit]').first().click()
        let cadastro
        for (let i = 0; i < 32 && !cadastro; i++) {
          for (const frame of aba.frames().filter(f => f.url().startsWith(atentum + '/'))) {
            const texto = await frame.locator('body').innerText({ timeout: 700 }).catch(() => '')
            const encontrado = texto.match(/Ocorrências\s*\|\s*Usuários\s*\|\s*(\d+)\s*-\s*([^\r\n|]+)/i)
            if (Number(encontrado?.[1]) === 1880) cadastro = encontrado[2]
          }
          if (!cadastro) await new Promise(resolve => setTimeout(resolve, 300))
        }
        console.info('Parque Atentum - consulta:', !cadastro ? 'código não disponível'
          : tituloParque(cadastro) ? 'identidade compatível' : 'código pertence a outro condomínio')
      } catch {
        console.info('Parque Atentum - consulta não confirmada')
      } finally {
        await aba.close()
      }
    } else {
      console.info('Parque Atentum - perfil cadastrado sem correspondência na configuração')
    }
  } finally {
    await browser.close()
  }
  process.exit(0)
}

const nomes = { lello: 'Lello', bbz: 'BBZ', manager: 'Manager', graiche: 'Graiche', habitacional: 'Habitacional', oma: 'OMA',
  atipass: 'Atipass', villagua: 'Villágua' }
let falhas = 0
let visitados = 0
let banco

async function gravar(codigo, nome, cotas, acordos) {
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
      falhas++
      console.error(codigo, 'acordos', 'vazio divergente; posição anterior preservada')
      acordos = undefined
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
    const { cotas, acordos } = await coletar(etapa)
    await gravar(codigo, nome, cotas, acordos)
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
      if (!perfil?.usuario || !perfil?.senha) { falhas++; console.error(a.codigo, 'credencial indisponível'); continue }
      const prefixo = a.perfil === 'PADRAO' ? 'AGENTE_LELLO' : 'AGENTE_LELLO_' + a.perfil
      falhas += await executarAlvos([a], { ESPELHO_DATABASE_URL: url, [prefixo + '_USUARIO']: perfil.usuario, [prefixo + '_SENHA']: perfil.senha })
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
