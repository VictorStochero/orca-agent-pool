import type { ChildProcess } from 'node:child_process'
import { constants } from 'node:os'
import { join } from 'node:path'
import { lancar, separarAtribuicoes } from '../executavel.ts'
import type { Paths } from '../paths.ts'
import { ramLivreGb } from '../pool/memoria.ts'
import type { ConfigFila, OrcaCli } from '../tipos.ts'
import { anotar, esperar, type InfoTrava, publicar, removerMelhorEsforco, vivoPadrao } from '../trava.ts'
import { detectarExecutor, type Executor } from './executores.ts'
import { registrarMedida } from './historico.ts'
import { contarListagem, planoDeListagem } from './listagem.ts'
import { aquecerOrfaos } from './orfao.ts'
import { comLimpezaDeBancos, limitarProcessos } from './processos.ts'
import { chaveFila, detectarRecurso, nomeProjeto } from './recurso.ts'
import { acompanharSaida } from './saida.ts'
import { iniciadosRecentes, limparTravasMortas, ocupantes, soltarVaga, TETO, temVagaLivre, tomarVaga } from './travas.ts'

const POLL_MS = 250
const GRAVAR_SAIDA_MS = 1000
const DRENAR_SAIDA_MS = 500
const RAM_CACHE_MS = 2000
const RECENTE_MS = 60_000
const LISTAGEM_MAX_MS = 120_000
const LISTAGEM_MAX_BYTES = 20 * 1024 * 1024

/** Avisos da fila como código + dados; quem exibe (CLI) traduz. */
export type EventoFila =
  | { codigo: 'aguardando'; fila: string }
  | { codigo: 'aguardando_ram'; livre: number; minimo: number }
  | { codigo: 'ocupada'; fila: string }
  | { codigo: 'sem_stack' }
  | { codigo: 'falha_inicio'; comando: string; erro: string }
  | { codigo: 'processos_ajustados'; de: string | null; para: string }
  | { codigo: 'tempos'; esperaS: number; execucaoS: number }

export type OpcoesRodar = {
  avisar?: (e: EventoFila) => void
  dir: string
  comando?: string[]
  config: ConfigFila
  p: Paths
  env?: NodeJS.ProcessEnv
  agora?: () => number
  dormir?: (ms: number) => Promise<void>
  orfao?: (f: { pid: number; inicio: number }) => boolean
  /** Consulta dos órfãos antes de ler as travas; padrão: `aquecerOrfaos` (nada, se `orfao` vier injetado). */
  aquecer?: () => Promise<void>
  /** Relê modo, vagas e teto a cada volta da espera; padrão: `config`, sem reler. */
  lerConfig?: () => ConfigFila
  /** Orca para ler a RAM livre quando `fila.ram_min` > 0; sem ele (e sem `ramLivre`) o portão não bloqueia. */
  orca?: OrcaCli
  /** GB livres (null = inconclusivo); padrão: `ramLivreGb(orca)`. Os testes injetam um falso. */
  ramLivre?: () => Promise<number | null>
  /** Comando que lista os testes (total da barra de progresso); padrão: `planoDeListagem`. Os testes trocam para não chamar php de verdade. */
  listagem?: (comando: string[]) => string[] | null
}

/** `VAR=x cmd` vira env do filho (o spawn não interpreta atribuição); `FOO=bar` sozinho segue sendo o comando. */
function prepararComando(palavras: string[], env: NodeJS.ProcessEnv): { argv: string[]; envTeste: NodeJS.ProcessEnv } {
  let { vars, resto } = separarAtribuicoes(palavras)
  if (vars.length && !resto.length) {
    resto = palavras.slice(-1)
    vars = vars.slice(0, -1)
  }
  return { argv: resto, envTeste: { ...env, ...Object.fromEntries(vars) } }
}

/** Roda o teste esperando a vez (vaga da fila e depois a do teto da máquina). Devolve o código do teste; 75 se a espera estourar. */
export async function rodarNaFila(o: OpcoesRodar): Promise<number> {
  const env = o.env ?? process.env
  const avisar = o.avisar ?? (() => {})
  const agora = o.agora ?? Date.now
  const dormir = o.dormir ?? esperar
  const { p, config } = o

  const { argv, envTeste } = prepararComando(o.comando ?? [], env)
  const executor: Executor | null = argv.length ? { nome: 'custom', comando: argv, paralelo: () => [] } : detectarExecutor(o.dir)
  if (!executor) {
    avisar({ codigo: 'sem_stack' })
    return 2
  }
  const recurso = detectarRecurso(o.dir, envTeste, executor)
  const projeto = nomeProjeto(o.dir)
  const chaveDe = (c: ConfigFila) => chaveFila(c.modo, recurso, projeto)
  const baseTeto = join(p.fila, TETO)
  // Modo banco: 1 vaga por banco de teste, senão dois runs derrubam os bancos paralelos um do outro; sem banco (geral, container) vale fila.vagas.
  const ehBanco = recurso !== 'geral' && !recurso.startsWith('container ')
  const vagasDe = (c: ConfigFila) => {
    if (c.modo === 'projeto') return c.vagasPorProjeto
    return c.modo === 'banco' && ehBanco ? 1 : c.vagas
  }
  let atual = config
  /** Config ilegível ou inválida: fica a última lida. */
  const reler = () => {
    try {
      if (o.lerConfig) atual = o.lerConfig()
    } catch {
      // mantém os valores anteriores
    }
  }

  /** fila.processos relido na espera: teto nas flags de paralelismo do comando explícito; paralelismo do executor detectado. */
  const ajustado = () => {
    const r = argv.length
      ? limitarProcessos(argv, atual.processos)
      : { comando: [...executor.comando, ...executor.paralelo(atual.processos)], ajustes: [] }
    // Apagar banco é alteração na máquina: só com fila.limpar_bancos ligado pelo usuário.
    return atual.limparBancos ? { ...r, comando: comLimpezaDeBancos(r.comando) } : r
  }
  const dirEspera = join(p.espera, String(process.pid))
  const info = (fila: string): InfoTrava => ({
    pid: process.pid,
    inicio: agora(),
    recurso,
    worktree: o.dir,
    projeto,
    comando: ajustado().comando.join(' '),
    fila,
  })
  /** Consulta os órfãos do Windows antes da leitura das travas (que só olha o cache); `o.orfao` injetado dispensa. */
  const aquecer = o.aquecer ?? (() => (o.orfao ? Promise.resolve() : aquecerOrfaos(p, vivoPadrao)))
  await aquecer()
  limparTravasMortas(p, vivoPadrao, o.orfao)

  let sinal: NodeJS.Signals | null = null
  let filho: ChildProcess | null = null
  let listando = null as ChildProcess | null
  const aoSinal = (s: NodeJS.Signals) => {
    sinal = s
    filho?.kill()
    listando?.kill()
  }
  process.on('SIGINT', aoSinal)
  process.on('SIGTERM', aoSinal)

  const inicio = agora()
  const limite = inicio + config.esperaMaxS * 1000
  let lancadoEm: number | null = null
  /** Registra e avisa espera e execução; devolve o próprio código. */
  const medir = (codigo: number): number => {
    const fim = agora()
    const segundos = (ms: number) => Math.round(ms / 100) / 10
    const tempos = { esperaS: segundos((lancadoEm ?? fim) - inicio), execucaoS: segundos(fim - (lancadoEm ?? fim)) }
    registrarMedida(p, {
      inicio: new Date(inicio).toISOString(),
      ...tempos,
      codigo,
      projeto,
      processos: atual.processos,
      vagas: vagasDe(atual),
      teto: atual.teto,
    })
    avisar({ codigo: 'tempos', ...tempos })
    return codigo
  }
  const lerRam = o.ramLivre ?? (o.orca ? () => ramLivreGb(o.orca!) : async () => null)
  let leitura: { em: number; livre: number | null } | null = null
  /** Bloqueio por RAM (null = livre para seguir): a livre, descontado o mínimo de cada teste iniciado há menos de 60 s, precisa cobrir o mínimo. */
  async function faltaRam(): Promise<{ livre: number; minimo: number } | null> {
    const minimo = atual.ramMinGb ?? 0
    if (!(minimo > 0)) return null
    // Teto cheio: a vaga não sai de qualquer jeito, e a leitura da RAM (orca diagnostics) é cara.
    if (!temVagaLivre(baseTeto, atual.teto, vivoPadrao, o.orfao)) return null
    if (!leitura || agora() - leitura.em >= RAM_CACHE_MS) leitura = { em: agora(), livre: await lerRam() }
    const { livre } = leitura
    if (livre === null) return null
    const recentes = iniciadosRecentes(p, agora(), RECENTE_MS, vivoPadrao, o.orfao)
    return livre - minimo * recentes >= minimo ? null : { livre, minimo }
  }

  let vagaFila = null as { chave: string; base: string; vaga: number } | null
  let vagaTeto: number | null = null

  /** Quem gasta vaga na fila `chave` no modo atual, fora este teste. */
  const gastam = (chave: string, minha: string | null) =>
    ocupantes(p, chave, i => chaveFila(atual.modo, i.recurso ?? '', i.projeto ?? ''), minha, vivoPadrao, o.orfao)

  function tomarDaFila(): boolean {
    const chave = chaveDe(atual)
    const n = vagasDe(atual)
    const { indices, deFora } = gastam(chave, null)
    // Maior índice que se pode tomar: os ocupados acima dele e os de outra pasta também gastam o limite.
    let m = n
    while (m > 0 && m + deFora + indices.filter(i => i > m).length > n) m--
    const base = join(p.fila, chave)
    const vaga = tomarVaga(base, m, info(chave), vivoPadrao, o.orfao)
    if (vaga !== null) vagaFila = { chave, base, vaga }
    return vaga !== null
  }

  /** A vaga segurada ainda é da fila do modo atual e cabe no limite dela? */
  function aindaVale({ chave, base, vaga }: NonNullable<typeof vagaFila>): boolean {
    if (chave !== chaveDe(atual)) return false
    const { indices, deFora } = gastam(chave, join(base, String(vaga)))
    return indices.length + deFora < vagasDe(atual)
  }

  let registrado: { fila: string; comando: string | null } | null = null
  let avisada: string | null = null
  let avisouRam = false
  const apagarEspera = () => {
    removerMelhorEsforco(dirEspera)
    registrado = null
  }

  /**
   * Espera a vaga da fila ou, já com ela (`noTeto`), a do teto e a RAM. 'desistiu': prazo ou sinal; 'trocou': a vaga da fila
   * deixou de valer no modo atual.
   */
  async function pegar(noTeto: boolean): Promise<'pegou' | 'trocou' | 'desistiu'> {
    for (;;) {
      // O sinal é conferido depois da última espera antes do tomarVaga (o aquecimento; o dormir fecha a volta
      // anterior), senão a vaga que abre lança o teste de um agente já interrompido.
      await aquecer()
      reler()
      const ram = noTeto ? await faltaRam() : null
      // A leitura da RAM demora: a fila é conferida com a config de quando se lança.
      if (noTeto) {
        reler()
        if (!aindaVale(vagaFila!)) return 'trocou'
      }
      if (sinal) return 'desistiu'
      if (!noTeto) {
        if (tomarDaFila()) return 'pegou'
      } else if (!ram) {
        vagaTeto = tomarVaga(baseTeto, atual.teto, info(TETO), vivoPadrao, o.orfao)
        if (vagaTeto !== null) return 'pegou'
      }
      if (agora() >= limite) return 'desistiu'
      const fila = noTeto ? TETO : chaveDe(atual)
      const i = info(fila)
      if (!registrado) {
        removerMelhorEsforco(dirEspera)
        publicar(dirEspera, i)
      } else if (fila !== registrado.fila || i.comando !== registrado.comando) anotar(dirEspera, { fila, comando: i.comando })
      registrado = { fila, comando: i.comando }
      if (fila !== avisada) {
        avisar({ codigo: 'aguardando', fila })
        avisada = fila
      }
      if (ram && !avisouRam) {
        avisar({ codigo: 'aguardando_ram', ...ram })
        avisouRam = true
      }
      await dormir(POLL_MS)
    }
  }

  const soltarDaFila = () => {
    if (vagaFila) soltarVaga(vagaFila.base, vagaFila.vaga)
    vagaFila = null
  }

  const limpezas: (() => void)[] = []
  try {
    // Depois de uma troca, o registro de espera fica até o fim: apagá-lo zeraria a contagem de quem espera.
    let trocou = false
    while ((await pegar(false)) === 'pegou') {
      if (!trocou) apagarEspera()
      if ((await pegar(true)) !== 'trocou') break
      trocou = true
      soltarDaFila()
    }
    apagarEspera()
    if (vagaTeto === null) {
      if (sinal) return medir(128 + (constants.signals[sinal] ?? 0))
      avisar({ codigo: 'ocupada', fila: vagaFila ? TETO : chaveDe(atual) })
      return medir(75)
    }
    const dirFila = join(vagaFila!.base, String(vagaFila!.vaga))

    const { comando: lancado, ajustes } = ajustado()
    for (const a of ajustes) avisar({ codigo: 'processos_ajustados', ...a })
    lancadoEm = agora()
    const code = await new Promise<number>(resolve => {
      filho = lancar(lancado, o.dir, { CI: '1', ...envTeste }, ['inherit', 'pipe', 'pipe'])
      const dirs = [dirFila, join(baseTeto, String(vagaTeto))]
      if (filho.pid) {
        const f = { pid: filho.pid, inicio: agora() }
        for (const d of dirs) anotar(d, { filho: f, comando: lancado.join(' ') })
      }
      // Grava a primeira saída na hora e depois no máximo 1x/s; a última fica pendente num timer.
      const acomp = acompanharSaida(agora)
      let ultima = 0
      let pendente: NodeJS.Timeout | null = null
      const gravar = () => {
        pendente = null
        ultima = agora()
        const saida = acomp.estado()
        if (saida) for (const d of dirs) anotar(d, { saida })
      }
      const aoChunk = (fonte: 'out' | 'err') => {
        const destino = fonte === 'out' ? process.stdout : process.stderr
        const origem = fonte === 'out' ? filho!.stdout : filho!.stderr
        let aberto = true
        const retomar = () => origem?.resume()
        // Erro de escrita (EPIPE: leitor fechou o pipe) só para o repasse; a fila segue lendo o filho.
        const aoErro = () => {
          aberto = false
          retomar()
        }
        destino.on('error', aoErro)
        destino.on('drain', retomar)
        limpezas.push(() => {
          destino.off('error', aoErro)
          destino.off('drain', retomar)
        })
        return (chunk: Buffer) => {
          // Bytes crus ao terminal: o filho pode escrever em codepage e recodificar corromperia.
          if (aberto) {
            try {
              // Contrapressão: o filho fica parado no pipe até o terminal drenar.
              if (!destino.write(chunk)) origem?.pause()
            } catch {
              aberto = false
            }
          }
          visto(fonte, chunk)
        }
      }
      const visto = (fonte: 'out' | 'err', chunk: Buffer) => {
        acomp.receber(fonte, chunk)
        if (pendente) return
        const espera = ultima + GRAVAR_SAIDA_MS - agora()
        if (espera <= 0) gravar()
        else pendente = setTimeout(gravar, espera)
      }
      filho.stdout?.on('data', aoChunk('out'))
      filho.stderr?.on('data', aoChunk('err'))
      let folga: NodeJS.Timeout | null = null
      let terminou = false
      const fim = (codigo: number) => {
        terminou = true
        if (pendente) clearTimeout(pendente)
        if (folga) clearTimeout(folga)
        listando?.kill()
        resolve(codigo)
      }

      // Em paralelo, sem atrasar o teste: lista os testes só para saber o total (a % da barra); qualquer falha é ignorada.
      const plano = (o.listagem ?? planoDeListagem)(lancado)
      if (plano) {
        const partes: Buffer[] = []
        let bytes = 0
        const l = lancar(plano, o.dir, { CI: '1', ...envTeste }, ['ignore', 'pipe', 'pipe'])
        listando = l
        const limiteListagem = setTimeout(() => l.kill(), LISTAGEM_MAX_MS)
        l.stdout?.on('data', (c: Buffer) => {
          bytes += c.length
          if (bytes <= LISTAGEM_MAX_BYTES) partes.push(c)
        })
        l.stderr?.resume()
        l.on('error', () => clearTimeout(limiteListagem))
        l.on('close', code => {
          clearTimeout(limiteListagem)
          if (listando === l) listando = null
          if (code !== 0 || bytes > LISTAGEM_MAX_BYTES || terminou) return
          const n = contarListagem(Buffer.concat(partes).toString('utf8'))
          if (n === null) return
          acomp.definirTotal(n)
          if (pendente) clearTimeout(pendente)
          gravar()
        })
      }
      filho.on('error', e => {
        avisar({ codigo: 'falha_inicio', comando: lancado[0], erro: e.message })
        fim(127)
      })
      // O código vem do `exit`: um neto que herdou a saída segura o `close` e prenderia as vagas.
      filho.on('exit', (c, s) => {
        const codigo = c ?? 128 + (constants.signals[s as NodeJS.Signals] ?? 0)
        // Leitura pausada = terminal lento e saída ainda por repassar: a folga só conta com o repasse em dia.
        const soltar = () => {
          if (filho?.stdout?.isPaused() || filho?.stderr?.isPaused()) {
            folga = setTimeout(soltar, DRENAR_SAIDA_MS)
            return
          }
          filho?.stdout?.destroy()
          filho?.stderr?.destroy()
          fim(codigo)
        }
        folga = setTimeout(soltar, DRENAR_SAIDA_MS)
        filho?.once('close', () => fim(codigo))
      })
    })

    return medir(code)
  } finally {
    for (const l of limpezas) l()
    listando?.kill()
    apagarEspera()
    if (vagaTeto !== null) soltarVaga(baseTeto, vagaTeto)
    soltarDaFila()
    process.off('SIGINT', aoSinal)
    process.off('SIGTERM', aoSinal)
  }
}
