import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { gravarAtomico } from './atomico.ts'

/** Processo lançado pelo dono e hora (ms) logo após o spawn; sobrevive ao dono morto (ver `orfaoVivo`). */
export type Filho = { pid: number; inicio: number }

export type InfoTrava = {
  pid: number
  /** ms desde a época: início da execução (trava) ou da espera (registro de espera). */
  inicio: number
  recurso: string | null
  worktree: string | null
  projeto: string | null
  comando: string | null
  fila: string
  /** Identifica uma aquisição de `comTrava`: só ela pode soltar a trava. */
  marca?: string
  filho?: Filho
  /** Última saída do teste (ver `acompanharSaida`); gravada no máximo uma vez por segundo. */
  saida?: {
    ts: number
    linha: string | null
    linhas: number
    pct: number | null
    feitos: number | null
    total: number | null
    /** Testes que passaram/falharam, contados dos símbolos e marcas da saída; null sem nenhuma contagem. */
    passou: number | null
    falhou: number | null
  }
}

export function vivoPadrao(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export const esperar = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Remove sem lançar: no Windows o arquivo preso (antivírus, indexador) faz o rmdir falhar com ENOTEMPTY/EBUSY/EPERM.
 * Sobra temporária (`.tmp-*`, `.morta-*`) começa com "." e `pastas()` a ignora; sobra de vaga ou de espera removida direto fica visível e é recuperada como de dono morto.
 */
export function removerMelhorEsforco(dir: string): void {
  try {
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    })
  } catch {
    // a sobra é tratada como acima
  }
}

/** Cria `dir` já com os arquivos (pasta temporária + rename): ou existe inteira, ou não existe. Falso se já estava ocupado. */
export function publicarArquivos(dir: string, arquivos: Record<string, string>): boolean {
  const pai = dirname(dir)
  mkdirSync(pai, { recursive: true })
  const tmp = join(pai, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(tmp)
  try {
    for (const [nome, conteudo] of Object.entries(arquivos)) writeFileSync(join(tmp, nome), conteudo)
    renameSync(tmp, dir)
    return true
  } catch {
    removerMelhorEsforco(tmp)
    return false
  }
}

export const publicar = (dir: string, info: Partial<InfoTrava> & { pid: number }): boolean =>
  publicarArquivos(dir, { 'info.json': JSON.stringify(info) })

/** Regrava campos da trava ou da espera sem o leitor concorrente ver a trava pela metade. Best effort. */
export function anotar(dir: string, campos: Partial<InfoTrava>): void {
  try {
    const info = lerInfo(dir)
    if (!info) return
    gravarAtomico(join(dir, 'info.json'), JSON.stringify({ ...info, ...campos }))
  } catch {
    // sem a anotação fica o que já estava gravado (na trava, só o dono)
  }
}

export function lerInfo(dir: string): Partial<InfoTrava> | null {
  try {
    return JSON.parse(readFileSync(join(dir, 'info.json'), 'utf8'))
  } catch {
    return null
  }
}

/** Subpastas de `dir` que não começam com ".": as temporárias de `publicarArquivos` ficam de fora. */
export const pastas = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.'))
      .map(d => d.name)
  } catch {
    return []
  }
}

/** Sobra de `.retirando-*` mais velha que isto é de uma retirada interrompida. */
const RETIRADA_VELHA_MS = 5_000

/**
 * Tira `dir` por rename e apaga a cópia: um `publicar` que caia depois do rename cria outra pasta, que a remoção não alcança.
 * No Windows o rename falha (EPERM) com um arquivo da pasta aberto por outro processo: aí remove no lugar, que não tem a janela do POSIX.
 */
export function retirar(dir: string): void {
  const morta = join(dirname(dir), `.morta-${process.pid}-${Math.random().toString(36).slice(2)}`)
  try {
    renameSync(dir, morta)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') removerMelhorEsforco(dir)
    return
  }
  removerMelhorEsforco(morta)
}

/** ms desde a última mexida (negativo: data no futuro); null se a pasta sumiu, 0 se não dá para saber. */
function idadeMs(caminho: string): number | null {
  try {
    return Date.now() - statSync(caminho).mtimeMs
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : 0
  }
}

/** Existe e está há mais de `ms` sem mexida, ou datada mais que isso no futuro (relógio voltou). */
function parada(dir: string, ms: number): boolean {
  const idade = idadeMs(dir)
  return idade !== null && Math.abs(idade) > ms
}

/** Sem `info.json` legível, a pasta recém-mexida é uma soltura, publicação ou regravação em curso: a vaga está em uso. */
export const emUso = (dir: string): boolean => idadeMs(dir) !== null && !parada(dir, RETIRADA_VELHA_MS)

/**
 * Retira `dir` só se `esperado` aceitar o que está lá. A retirada é serializada por uma trava curta ao lado: quem publica só
 * cria `dir` quando ele não existe, então ninguém o troca entre a releitura e a remoção.
 * Sem `info.json` legível só sai a parada: a recém-mexida está em uso, e a sumida pode estar sendo publicada.
 */
function retirarSe(dir: string, esperado: (info: Partial<InfoTrava> | null) => boolean): void {
  const retirando = join(dirname(dir), `.retirando-${basename(dir)}`)
  // `retirar` e não `removerMelhorEsforco`: morrer no meio não pode deixar a sobra sem o pid.
  if (!publicar(retirando, { pid: process.pid })) {
    const dono = lerInfo(retirando)?.pid
    // A de quem morreu sai já: quem solta desiste antes do prazo dela.
    if ((dono !== undefined && !vivoPadrao(dono)) || parada(retirando, RETIRADA_VELHA_MS)) retirar(retirando)
    return
  }
  try {
    const info = lerInfo(dir)
    if (info === null && !parada(dir, RETIRADA_VELHA_MS)) return
    if (esperado(info)) retirar(dir)
  } finally {
    retirar(retirando)
  }
}

/** Tira uma trava cujo dono morreu, só se o dono ainda for `pidEsperado`. */
// shortcut: fora do Windows o órfão de dono morto não é detectado (a vaga é recuperada com ele vivo); upgrade: grupo de processos.
export function tirarTravaMorta(dir: string, pidEsperado: number | null): void {
  retirarSe(dir, info => (info?.pid ?? null) === pidEsperado)
}

export class TravaOcupada extends Error {}

/**
 * Passado este prazo, a trava de `comTrava` é abandonada e sai mesmo com o dono vivo (pid reaproveitado, processo suspenso,
 * soltura que falhou). Folga sobre a config e o pool, que sob a trava só leem e gravam arquivos, sem esperar nada: ms, e
 * segundos se o Windows segurar um arquivo.
 */
const PRAZO_ABANDONO_MS = 60_000

/**
 * Roda `fn` com a trava entre processos em `dir` (dono = este pid), soltando-a no fim; `TravaOcupada` se passar de `limiteMs`
 * esperando. `fn` chama `minha()` antes de publicar o que leu: falso quer dizer que o prazo passou e a trava é de outro.
 */
export async function comTrava<T>(
  dir: string,
  limiteMs: number,
  fn: (minha: () => boolean) => T | Promise<T>,
  prazoMs = PRAZO_ABANDONO_MS,
): Promise<T> {
  const marca = randomUUID()
  if (!(await adquirir(dir, limiteMs, vivoPadrao, prazoMs, marca))) throw new TravaOcupada()
  try {
    return await fn(() => lerInfo(dir)?.marca === marca)
  } finally {
    await soltar(dir, marca)
  }
}

/**
 * Solta a trava desta aquisição, e só ela: quem voltou depois do prazo não apaga a de quem entrou. Retirada ocupada ou
 * `info.json` ilegível: tenta de novo, e o que sobrar sai pelo prazo.
 */
async function soltar(dir: string, marca: string): Promise<void> {
  for (let i = 0; i < 25 && existsSync(dir); i++) {
    if (i) await esperar(20)
    const info = lerInfo(dir)
    if (info && info.marca !== marca) return
    try {
      retirarSe(dir, atual => atual?.marca === marca)
    } catch {
      // sem disco ou sem permissão para a retirada: o que já foi decidido vale
    }
  }
}

/** Trava entre processos em `dir` (dono = este pid); retira a de dono morto ou parada há `prazoMs`. Falso se passou de `limiteMs` esperando. */
export async function adquirir(
  dir: string,
  limiteMs: number,
  vivo: (pid: number) => boolean = vivoPadrao,
  prazoMs = PRAZO_ABANDONO_MS,
  marca: string = randomUUID(),
): Promise<boolean> {
  const fim = Date.now() + limiteMs
  while (!tentarAdquirir(dir, vivo, prazoMs, marca)) {
    if (Date.now() > fim) return false
    await esperar(20)
  }
  return true
}

/** Uma tentativa: publica a trava ou, ocupada por dono morto ou além do prazo, a retira para a próxima. */
function tentarAdquirir(dir: string, vivo: (pid: number) => boolean, prazoMs: number, marca: string): boolean {
  if (publicar(dir, { pid: process.pid, marca })) return true
  const dono = lerInfo(dir)?.pid ?? null
  const velha = parada(dir, prazoMs)
  if (dono === null || !vivo(dono)) tirarTravaMorta(dir, dono)
  // O prazo é reconferido dentro da retirada: quem chega em segundo encontra a trava nova e a deixa.
  else if (velha) retirarSe(dir, () => parada(dir, prazoMs))
  return false
}
