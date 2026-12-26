import { existsSync, mkdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { gravarAtomico } from './atomico.ts'
import { nomeDoExecutavel } from './executavel.ts'

const SEM_PLUGIN =
  'agent-pool: plugin files not found. Open the Agent Pool panel in Orca and install the launcher again; if you removed the plugin, see Uninstall in its README.'

/** Aspas e quebra de linha fecham a string; `$` e crase (sh, PowerShell) e `%` (cmd, que roda o `.cmd`) expandem dentro das aspas duplas. */
export const CARACTERE_PROIBIDO = /["\r\n$`%]/

/**
 * Arquivos do lançador e o conteúdo de cada um: lança o CLI com o runtime do Orca (`ELECTRON_RUN_AS_NODE=1`); sem Orca, com o `node` do PATH.
 * `agent-pool` (sh) sempre; `agent-pool.cmd` no Windows. Sem o CLI (plugin removido ou versão antiga apagada) avisa e sai 1:
 * o Claude e o Codex mostram a falha do hook e deixam o comando seguir, sem travar o agente.
 */
export function arquivosLancador(bin: string, orcaExe: string | null, cli: string, plataforma: NodeJS.Platform): Record<string, string> {
  if ([orcaExe ?? '', cli].some(c => CARACTERE_PROIBIDO.test(c))) throw new Error('caminho inválido para o lançador')
  const barras = (c: string) => c.replace(/\\/g, '/')
  const sh = orcaExe ? `ELECTRON_RUN_AS_NODE=1 exec "${barras(orcaExe)}" "${barras(cli)}" "$@"` : `exec node "${barras(cli)}" "$@"`
  const r = {
    [join(bin, 'agent-pool')]: `#!/bin/sh\nif [ ! -f "${barras(cli)}" ]; then\n  echo "${SEM_PLUGIN}" >&2\n  exit 1\nfi\n${sh}\n`,
  }
  if (plataforma !== 'win32') return r
  const roda = orcaExe ? `setlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${orcaExe}" "${cli}" %*\r\n` : `node "${cli}" %*\r\n`
  r[join(bin, 'agent-pool.cmd')] =
    `@echo off\r\nif not exist "${cli}" (\r\n  echo ${SEM_PLUGIN} 1>&2\r\n  exit /b 1\r\n)\r\n${roda}exit /b %ERRORLEVEL%\r\n`
  return r
}

export function instalarLancador(bin: string, orcaExe: string | null, cli: string, plataforma: NodeJS.Platform): void {
  const arquivos = arquivosLancador(bin, orcaExe, cli, plataforma)
  mkdirSync(bin, { recursive: true })
  for (const [arq, conteudo] of Object.entries(arquivos)) gravarAtomico(arq, conteudo, arq.endsWith('.cmd') ? undefined : 0o755)
}

// shortcut: o nome do Electron no macOS não é conhecido aqui e cai no node; acrescentar quando for conferido num Mac.
const ELECTRON: Partial<Record<NodeJS.Platform, string>> = { linux: 'orca-ide', win32: 'Orca.exe' }

const caminhoDe = (plataforma: NodeJS.Platform) => (plataforma === 'win32' ? win32 : posix)

const ehArquivo = (c: string): boolean => existsSync(c) && statSync(c).isFile()

/** Executável do processo pai no Linux; null se não der para ler. */
function executavelDoPai(): string | null {
  try {
    return readlinkSync(`/proc/${process.ppid}/exe`)
  } catch {
    return null
  }
}

/** Electron do sistema (pacote de distribuição, ex.: `/usr/lib/electron45/electron`): traz o `default_app.asar` ao lado. */
const ehElectronDoSistema = (exe: string, existe: (c: string) => boolean): boolean =>
  posix.basename(exe) === 'electron' && existe(exe) && existe(posix.join(posix.dirname(exe), 'resources', 'default_app.asar'))

/**
 * Executável do Orca que o lançador chama; null = `node` do PATH. O `orca-runtime` não roda um arquivo:
 * vale o Electron da mesma instalação (`<raiz>/resources/runtime/bun-aot/orca-runtime`), se existir;
 * no Linux, senão, o Electron do sistema que abriu o `orca-runtime` (pacote sem Electron próprio, ex.: Arch).
 */
function executavelDoOrca(
  execPath: string,
  plataforma: NodeJS.Platform,
  existe: (c: string) => boolean,
  pai: () => string | null,
): string | null {
  const nome = nomeDoExecutavel(execPath)
  if (nome.startsWith('node')) return null
  if (nome !== 'orca-runtime') return execPath
  const electron = ELECTRON[plataforma]
  if (!electron) return null
  const caminho = caminhoDe(plataforma)
  const achado = caminho.join(caminho.dirname(execPath), '..', '..', '..', electron)
  if (existe(achado)) return achado
  // Pacote atualizado com o Orca aberto: o /proc marca o binário antigo, e o novo está no mesmo caminho.
  const doPai = plataforma === 'linux' ? pai()?.replace(/ \(deleted\)$/, '') : null
  return doPai && ehElectronDoSistema(doPai, existe) ? doPai : null
}

/** Electron do Orca que o lançador `sh` já chama; null se for outra coisa ou não existir (inclusive o `orca-runtime`, que não serve). */
function electronGravado(sh: string, plataforma: NodeJS.Platform, existe: (c: string) => boolean): string | null {
  const gravado = /^ELECTRON_RUN_AS_NODE=1 exec "([^"\r\n$`%]+)"/m.exec(readFileSync(sh, 'utf8'))?.[1]
  const electron = ELECTRON[plataforma]
  if (!gravado || !electron) return null
  const caminho = caminhoDe(plataforma)
  if (plataforma === 'linux' && ehElectronDoSistema(gravado, existe)) return gravado
  // O sh guarda `/`; o `.cmd` esperado usa o separador nativo.
  const exe = caminho.normalize(gravado)
  const nome = caminho.basename(exe)
  const mesmoNome = plataforma === 'win32' ? nome.toLowerCase() === electron.toLowerCase() : nome === electron
  // O CLI do Orca e os atalhos dele têm o mesmo nome do Electron e não rodam um arquivo: só a instalação traz o `app.asar`.
  const instalado = existe(caminho.join(caminho.dirname(exe), 'resources', 'app.asar'))
  return mesmoNome && instalado && existe(exe) ? exe : null
}

/**
 * Argumentos do lançador desta instalação: o Node 24 do Orca roda TypeScript direto (o plugin do catálogo não traz dist/);
 * fora do Orca, o `node` do PATH. O worker (instala) e o doctor (confere) montam o esperado pela mesma regra.
 */
export function argsLancador(
  bin: string,
  raizPlugin: string,
  execPath: string = process.execPath,
  plataforma: NodeJS.Platform = process.platform,
  existe: (c: string) => boolean = ehArquivo,
  pai: () => string | null = executavelDoPai,
): Parameters<typeof instalarLancador> {
  const orcaExe = executavelDoOrca(execPath, plataforma, existe, pai)
  return [bin, orcaExe, join(raizPlugin, 'src', 'cli', 'main.ts'), plataforma]
}

/** Lançador que os hooks chamam: `.cmd` no Windows, o script sh nos demais. */
export const caminhoLancador = (bin: string): string => join(bin, process.platform === 'win32' ? 'agent-pool.cmd' : 'agent-pool')

/** O `node` não sabe onde está o Orca: aceita o Electron já gravado; sem ele, espera o `node` do PATH. */
export function lancadorEsperado(
  bin: string,
  raizPlugin: string,
  execPath: string = process.execPath,
  plataforma: NodeJS.Platform = process.platform,
  existe: (c: string) => boolean = ehArquivo,
  pai: () => string | null = executavelDoPai,
): Record<string, string> {
  const args = argsLancador(bin, raizPlugin, execPath, plataforma, existe, pai)
  const sh = join(bin, 'agent-pool')
  if (nomeDoExecutavel(execPath).startsWith('node') && existsSync(sh)) args[1] = electronGravado(sh, plataforma, existe)
  return arquivosLancador(...args)
}

/** Conteúdo diferente do esperado = aponta para outra pasta do plugin ou do Orca (atualização). */
export function estadoLancador(esperado: Record<string, string>): 'ok' | 'ausente' | 'desatualizado' {
  const arquivos = Object.entries(esperado)
  if (arquivos.some(([f]) => !existsSync(f))) return 'ausente'
  return arquivos.every(([f, conteudo]) => readFileSync(f, 'utf8') === conteudo) ? 'ok' : 'desatualizado'
}
