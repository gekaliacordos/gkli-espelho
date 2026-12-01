const linkExpirado = 'Este link de recuperação é inválido ou expirou. Solicite outro.'
const muitasTentativas = 'Muitas tentativas. Aguarde um pouco e tente novamente.'

export function configurarRecuperacaoSenha({ authUrl, apiKey, login, email, password, status, esqueciSenha }) {
  const recuperar = document.querySelector('#recuperar-senha')
  const redefinir = document.querySelector('#redefinir-senha')
  const emailRecuperacao = document.querySelector('#email-recuperacao')
  const novaSenha = document.querySelector('#nova-senha')
  const confirmarSenha = document.querySelector('#confirmar-nova-senha')
  let token

  function exibir(formulario, mensagem = '', sucesso = false) {
    for (const form of [login, recuperar, redefinir]) form.hidden = form !== formulario
    status.textContent = mensagem
    status.toggleAttribute('data-sucesso', sucesso)
    formulario.querySelector('input').focus()
  }

  function requisitar(caminho, method, corpo, credencial) {
    const headers = { apikey: apiKey }
    if (corpo) headers['Content-Type'] = 'application/json'
    if (credencial) headers.Authorization = 'Bearer ' + credencial
    return fetch(authUrl + caminho, {
      method, headers, body: corpo && JSON.stringify(corpo), signal: AbortSignal.timeout(15000),
    })
  }

  function encerrarRecuperacao() {
    if (token) void requisitar('/logout?scope=local', 'POST', undefined, token).catch(() => {})
    token = undefined
    redefinir.reset()
  }

  function ocupado(form, valor) {
    for (const botao of form.querySelectorAll('button')) botao.disabled = valor
  }

  esqueciSenha.addEventListener('click', () => {
    emailRecuperacao.value = email.value.trim()
    password.value = ''
    exibir(recuperar)
  })
  esqueciSenha.disabled = false

  for (const botao of document.querySelectorAll('[data-voltar-login]')) {
    botao.addEventListener('click', () => {
      encerrarRecuperacao()
      exibir(login)
    })
  }

  recuperar.addEventListener('submit', async event => {
    event.preventDefault()
    ocupado(recuperar, true)
    status.textContent = ''
    delete status.dataset.sucesso
    try {
      const redirect = new URL('/', location.origin)
      const query = new URLSearchParams({ redirect_to: redirect.href })
      const resposta = await requisitar('/recover?' + query, 'POST', { email: emailRecuperacao.value.trim() })
      if (resposta.status === 429) status.textContent = muitasTentativas
      else if (resposta.ok) {
        email.value = emailRecuperacao.value.trim()
        exibir(login, 'Se o e-mail estiver cadastrado e habilitado para recuperação, você receberá um link para redefinir sua senha.', true)
      } else status.textContent = 'Não foi possível solicitar o link agora. Tente novamente.'
    } catch {
      status.textContent = 'Não foi possível solicitar o link agora. Tente novamente.'
    } finally {
      ocupado(recuperar, false)
    }
  })

  redefinir.addEventListener('submit', async event => {
    event.preventDefault()
    delete status.dataset.sucesso
    if (novaSenha.value !== confirmarSenha.value) {
      status.textContent = 'As senhas precisam ser iguais.'
      confirmarSenha.focus()
      return
    }
    if (!token) {
      exibir(recuperar, linkExpirado)
      return
    }
    ocupado(redefinir, true)
    status.textContent = ''
    try {
      const resposta = await requisitar('/user', 'PUT', { password: novaSenha.value }, token)
      if (resposta.ok) {
        encerrarRecuperacao()
        exibir(login, 'Senha atualizada. Entre com a nova senha.', true)
      } else {
        const { code } = await resposta.json().catch(() => ({}))
        if ([401, 403].includes(resposta.status) || ['session_not_found', 'bad_jwt', 'otp_expired'].includes(code)) {
          encerrarRecuperacao()
          exibir(recuperar, linkExpirado)
        } else if (code === 'weak_password') status.textContent = 'Escolha uma senha mais forte.'
        else if (code === 'same_password') status.textContent = 'Escolha uma senha diferente da anterior.'
        else if (resposta.status === 429) status.textContent = muitasTentativas
        else status.textContent = 'Não foi possível salvar a nova senha. Tente novamente.'
      }
    } catch {
      status.textContent = 'Não foi possível salvar a nova senha. Tente novamente.'
    } finally {
      ocupado(redefinir, false)
    }
  })

  const retorno = new URLSearchParams(location.hash.slice(1))
  if (retorno.get('type') === 'recovery' || retorno.get('error_code') === 'otp_expired') {
    history.replaceState(history.state, '', location.pathname + location.search)
    token = retorno.get('type') === 'recovery' ? retorno.get('access_token') : undefined
    if (token) exibir(redefinir)
    else exibir(recuperar, linkExpirado)
  }
}
