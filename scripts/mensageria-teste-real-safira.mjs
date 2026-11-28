import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import pg from 'pg'

const [email, telefone] = process.argv.slice(2)
if (process.argv.length !== 4 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email ?? '') || !/^55\d{11}$/.test(telefone ?? ''))
  throw Error('Informe os dois destinos autorizados para o teste Safira.')

const entrada = createInterface({ input: process.stdin, terminal: false })
const { value: conexao } = await entrada[Symbol.asyncIterator]().next()
entrada.close()
if (!conexao) throw Error('Conexão supervisionada ausente.')
const banco = new pg.Client({ connectionString: conexao, connectionTimeoutMillis: 10000 })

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
  const { rows: [{ teste }] } = await banco.query(
    'select espelho_privado.mensageria_reservar_teste_real_safira($1,$2) as teste', [email, telefone])
  assert.equal(teste.destino, email)
  const { estado, recibo } = await enviar(teste)
  await banco.query(`update espelho_privado.mensageria_teste_real_safira
    set smtp_resultado=$2,smtp_recibo=$3,concluido_em=now()
    where flow=$1 and canal='email' and reservado_em is not null and smtp_resultado is null`,
    [teste.flow, estado, recibo])
  console.log('SMTP: ' + estado + '. WhatsApp: tarefa registrada no worker GEKALI.')
} catch (erro) {
  console.error(/^[a-z_]+$/.test(erro.message) ? erro.message : 'teste_real_interrompido')
  process.exitCode = 1
} finally {
  await banco.end()
}
