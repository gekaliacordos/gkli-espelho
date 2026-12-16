import pg from 'pg'
import { textoEmailCobranca } from '../mensageria-email.mjs'
import { abrirEnvioKeila } from './graph.mjs'

const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const formatarCentavos = valor => moeda.format(valor / 100)

async function executar(env, modo) {
  const banco = new pg.Client({
    connectionString: env.KEILA_DATABASE_URL, connectionTimeoutMillis: 15000, statement_timeout: 25000,
  })
  if (!env.KEILA_DATABASE_URL) throw Error('banco_indisponivel')
  await banco.connect()
  try {
    if (modo === '--diagnostico') {
      const { rows: [fila] } = await banco.query('select espelho_privado.primeiro_lote_safira_pendente() as pendente')
      if (!await abrirEnvioKeila(env)) throw Error('transporte_indisponivel')
      console.log('Fila acessível e token da Keila obtido. Nenhuma mensagem enviada.')
      return fila.pendente
    }
    if (modo === '--pendencia') {
      const { rows: [fila] } = await banco.query('select espelho_privado.primeiro_lote_safira_pendente() as pendente')
      console.log('pendente=' + fila.pendente)
      return
    }
    if (modo !== '--enviar' || !Number.isFinite(Date.parse(env.SAFIRA_INICIO_CAPTACAO)))
      throw Error('execucao_fora_do_escopo')
    const transporte = await abrirEnvioKeila(env)
    if (!transporte) throw Error('transporte_indisponivel')
    let aceitos = 0
    let impedidos = 0
    let resultadoIncerto = false
    for (let i = 0; i < 53; i++) {
      const { rows: [{ mensagem }] } = await banco.query(
        'select espelho_privado.reservar_primeiro_lote_safira($1) as mensagem', [env.SAFIRA_INICIO_CAPTACAO])
      if (!mensagem) break
      if (mensagem.impedido) {
        impedidos++
        continue
      }
      const email = textoEmailCobranca({ condominio: 'Safira', captado_em: mensagem.captado_em },
        mensagem.unidade, mensagem.cotas, formatarCentavos)
      const aceito = await transporte.enviarAviso(mensagem.email, email.assunto, email.corpo).catch(() => false)
      await banco.query('select espelho_privado.concluir_primeiro_lote_safira($1,$2)', [mensagem.unidade, aceito])
      if (!aceito) {
        resultadoIncerto = true
        break
      }
      aceitos++
    }
    console.log('Aceitos pelo Graph: ' + aceitos + '. Impedidos na revalidação: ' + impedidos + '.')
    if (resultadoIncerto) throw Error('resultado_do_envio_a_conferir')
  } finally {
    await banco.end()
  }
}

executar(process.env, process.argv[2]).catch(erro => {
  const motivos = {
    nova_captacao_nao_confirmada: 'A captação nova do Safira não foi confirmada.',
    regua_ou_condominio_alterado: 'A régua ou o cadastro do Safira mudou.',
    resultado_do_envio_a_conferir: 'Envio interrompido para conferência, com a tentativa protegida de reenvio.',
    transporte_indisponivel: 'Transporte da Keila indisponível.',
  }
  console.error(motivos[erro.message] ?? 'Falha ao acessar a fila ou a caixa da Keila.')
  process.exitCode = 1
})
