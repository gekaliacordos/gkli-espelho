import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import pg from 'pg'
import { lerRespostaTesteSafira } from '../keila/graph.mjs'

const id = process.env.KEILA_TESTE_EMAIL_ID || 'SIM-SAFIRA-20261129-01-inicio'
const banco = new pg.Client({ connectionString: process.env.KEILA_DATABASE_URL, connectionTimeoutMillis: 10000 })

const smtp = String.raw`
import json,smtplib,ssl,sys,uuid
from email.message import EmailMessage
d=json.load(sys.stdin)
c=d["smtp"]
m=EmailMessage()
m["From"]=c["remetente"]
m["To"]=d["destino"]
m["Subject"]=d["assunto"]
m["Message-ID"]="<safira-teste-"+uuid.uuid4().hex+"@gekali.com.br>"
if d.get("responde_a"):
 m["In-Reply-To"]=d["responde_a"]
 m["References"]=d["responde_a"]
m.set_content(d["mensagem"])
estado="incerto"
recibo=None
try:
 with smtplib.SMTP(c["host"],c["porta"],timeout=15) as s:
  s.starttls(context=ssl.create_default_context())
  s.login(c["usuario"],c["senha"])
  s.send_message(m,from_addr=c["remetente"],to_addrs=[d["destino"]])
  estado="aceito_smtp"
  recibo=m["Message-ID"]
except (smtplib.SMTPAuthenticationError,smtplib.SMTPRecipientsRefused,smtplib.SMTPSenderRefused,smtplib.SMTPDataError):
 if recibo is None: estado="recusado"
except (OSError,smtplib.SMTPException):
 pass
print(json.dumps({"estado":estado,"recibo":recibo}))
`

async function enviar(teste) {
  return new Promise(resolve => {
    const proc = spawn('python3', ['-c', smtp], { stdio: ['pipe', 'pipe', 'ignore'] })
    const falha = { estado: 'incerto', recibo: null }
    let resposta = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', parte => { resposta += parte })
    proc.stdin.on('error', () => {})
    proc.on('error', () => resolve(falha))
    proc.on('close', codigo => {
      if (codigo) return resolve(falha)
      try { resolve(JSON.parse(resposta)) } catch { resolve(falha) }
    })
    proc.stdin.end(JSON.stringify(teste))
  })
}

try {
  await banco.connect()
  const respostas = await lerRespostaTesteSafira(process.env)
  for (const resposta of respostas) await banco.query(`insert into espelho_privado.keila_respostas_teste_email_safira
    (mensagem_id,recebido_em,corpo) values ($1,$2,$3) on conflict do nothing`, [resposta.id, resposta.recebido, resposta.corpo])
  console.log('Respostas de teste localizadas: ' + respostas.length)
  const { rows: [{ teste }] } = await banco.query(
    'select espelho_privado.keila_reservar_email_teste_safira($1) as teste', [id])
  if (!teste) {
    console.log('O e-mail de teste não está disponível para uma nova tentativa.')
  } else {
    assert.equal(teste.destino, 'julio.baia@gekali.com.br')
    const { estado, recibo } = await enviar({
      ...teste,
      responde_a: id.endsWith('-confirmacao') ? '<safira-teste-6168f3b9bf6446d5ae7d17ab6183b249@gekali.com.br>' : undefined,
    })
    await banco.query('select espelho_privado.keila_concluir_email_teste_safira($1,$2,$3)', [id, estado, recibo])
    console.log('SMTP: ' + estado)
    if (estado !== 'aceito_smtp') process.exitCode = 1
  }
} catch (erro) {
  console.error(/^[a-z_]+$/.test(erro.message) ? erro.message : 'teste_email_interrompido')
  process.exitCode = 1
} finally {
  await banco.end()
}
