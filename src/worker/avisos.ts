// Notificações do sistema: transforma o Estado em avisos e dispara só os que aparecem (condição nova ou que sumiu e voltou).
import { CURTA_MAX, LONGA_MAX } from '../core/pool/escolha.ts'
import type { Alerta, Estado } from '../protocol.ts'

export type Aviso = { chave: string; titulo: string; corpo: string }

const pt = {
  parado: 'Teste parado',
  paradoCorpo: (pid: string, onde: string) => `pid ${pid} em ${onde}. Veja a fila no painel.`,
  semSaida: (min: number) => `Teste sem saída há ${min} min`,
  semSaidaCorpo: (pid: string, onde: string) => `pid ${pid} em ${onde}. Confira se travou.`,
  semLogin: (conta: string) => `${conta} perdeu o login`,
  semLoginCorpo: (acao?: string) => `O pool parou de usar a conta.${acao ? ` Para resolver: ${acao}` : ''}`,
  semLoginCongelada: 'O Orca parou de medir a conta. Confira o login no CLI da conta e atualize o uso no Orca.',
  cota: (conta: string, limite: number, janela: 'curta' | 'longa') =>
    `${conta} passou de ${limite}% ${janela === 'curta' ? 'nas 5 h' : 'na semana'}`,
  cotaCorpo: (usado: number) => `${usado}% usado. O pool só a usa se não houver outra.`,
}
const en: typeof pt = {
  parado: 'Stopped test',
  paradoCorpo: (pid, onde) => `pid ${pid} in ${onde}. Check the queue in the panel.`,
  semSaida: min => `Test with no output for ${min} min`,
  semSaidaCorpo: (pid, onde) => `pid ${pid} in ${onde}. Check whether it hung.`,
  semLogin: conta => `${conta} lost its sign-in`,
  semLoginCorpo: acao => `The pool stopped using the account.${acao ? ` To fix it: ${acao}` : ''}`,
  semLoginCongelada: "Orca stopped measuring the account. Check the sign-in in the account's CLI, then refresh usage in Orca.",
  cota: (conta, limite, janela) => `${conta} is over ${limite}% ${janela === 'curta' ? 'in the 5 h window' : 'for the week'}`,
  cotaCorpo: usado => `${usado}% used. The pool only uses it when no other account is available.`,
}

const textosPara = (idioma: string) => (idioma.toLowerCase().startsWith('pt') ? pt : en)

function doAlerta(a: Alerta, x: typeof pt): Aviso | null {
  const p = a.params ?? {}
  const pid = p.pid == null ? '?' : String(p.pid)
  const onde = p.onde ?? '–'
  // pid null (registro sem pid): `onde` identifica o teste.
  const id = p.pid == null ? onde : pid
  switch (a.codigo) {
    case 'teste_parado':
      return { chave: `teste_parado:${id}`, titulo: x.parado, corpo: x.paradoCorpo(pid, onde) }
    case 'teste_sem_saida':
      return { chave: `teste_sem_saida:${id}`, titulo: x.semSaida(p.min ?? 0), corpo: x.semSaidaCorpo(pid, onde) }
    case 'sem_login':
      return {
        chave: `sem_login:${p.conta ?? ''}`,
        titulo: x.semLogin(p.conta ?? ''),
        corpo: p.detalhe === 'orca_congelada' ? x.semLoginCongelada : x.semLoginCorpo(a.acao),
      }
    default:
      return null // config ilegível, Orca fora do ar e erro de medida ficam só no painel
  }
}

/** Avisos da condição atual do Estado, na ordem: alertas (testes, login) e depois a cota das contas ativas. */
export function avisosDoEstado(e: Estado, idioma: string): Aviso[] {
  const x = textosPara(idioma)
  const avisos = e.alertas.flatMap(a => doAlerta(a, x) ?? [])
  for (const c of e.pool.contas) {
    if (!c.ativo || !c.cota) continue
    if (c.cota.alerta_curta)
      avisos.push({ chave: `alerta_curta:${c.nome}`, titulo: x.cota(c.nome, CURTA_MAX, 'curta'), corpo: x.cotaCorpo(c.cota.curta ?? 0) })
    if (c.cota.alerta_longa)
      avisos.push({ chave: `alerta_longa:${c.nome}`, titulo: x.cota(c.nome, LONGA_MAX, 'longa'), corpo: x.cotaCorpo(c.cota.longa ?? 0) })
  }
  return avisos
}

type Opcoes = {
  mostrar: (a: Aviso) => unknown
  ligado: () => boolean | Promise<boolean>
  idioma: () => string | Promise<string>
  erro?: (mensagem: string) => void
}

/**
 * Devolve a verificação a rodar a cada leitura do Estado. As chaves de pé ficam na memória: um aviso sai quando a chave
 * aparece, e de novo só depois de sumir. Com o interruptor desligado as chaves seguem sendo anotadas, então ligar não despeja o que já estava de pé.
 */
export function criarAvisos(o: Opcoes): (e: Estado) => Promise<void> {
  let dePe = new Set<string>()
  // Em fila: a coleta e o relógio podem chamar juntos, e duas verificações em paralelo avisariam a mesma chave duas vezes.
  let fila: Promise<void> = Promise.resolve()
  const verificar = async (e: Estado) => {
    const idioma = await o.idioma()
    const atuais = avisosDoEstado(e, idioma)
    const novos = atuais.filter(a => !dePe.has(a.chave))
    dePe = new Set(atuais.map(a => a.chave))
    if (novos.length === 0 || !(await o.ligado())) return
    for (const a of novos) {
      try {
        await o.mostrar(a)
      } catch (e) {
        // shortcut: notificação recusada (sem permissão, Orca fechado) não se repete; volta quando a condição sumir e reaparecer.
        o.erro?.(`notificação ${a.chave}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
  return e => {
    const r = fila.then(() => verificar(e))
    fila = r.catch(() => undefined)
    return r
  }
}
