import { resolve } from 'node:path'
import { carregar } from '../../core/config.ts'
import { type Decisao, decidir, decidirArquivo } from '../../core/hook/decisao.ts'
import { caminhoLancador } from '../../core/lancador.ts'
import { expandirHome } from '../../core/paths.ts'
import { temReservaViva } from '../../core/pool/vagas.ts'
import { TOOL_MCP } from '../../hooks/claude.ts'
import { type Ctx, caminhos, Uso } from '../ctx.ts'
import { textosPara } from '../textos.ts'

type EntradaHook =
  | {
      tool_name?: string
      tool_input?: Record<string, unknown>
      command?: unknown
      cmd?: unknown
      input?: unknown
      toolCall?: { id?: string; name?: string; args?: Record<string, unknown> }
    }
  | null
  | undefined

const valorDoComando = (e: EntradaHook) => e?.tool_input?.command ?? e?.tool_input?.cmd ?? e?.command ?? e?.cmd

/** PowerShell pelo nome da ferramenta (Claude) ou pelo primeiro item da lista do comando (Codex). */
function ehPowerShell(e: EntradaHook): boolean {
  if (/^PowerShell$/i.test(e?.tool_name ?? '')) return true
  const v = valorDoComando(e)
  const programa = Array.isArray(v) ? String(v[0]).split(/[\\/]/).pop() : undefined
  return /^(?:powershell|pwsh)(?:\.exe)?$/i.test(programa ?? '')
}

/** Comando do JSON do hook: string, lista do Codex (`["bash","-lc","…"]`), ou `toolCall` do Antigravity. */
export function comandoDe(entrada: unknown): string | null {
  const e = entrada as EntradaHook
  if (e?.toolCall?.name === 'run_command') {
    const cmd = e.toolCall.args?.CommandLine
    return typeof cmd === 'string' ? cmd : null
  }
  if (e?.tool_name && !/^(?:functions\.)?(?:Bash|PowerShell|exec_command|shell|shell_command|run_shell_command)$/i.test(e.tool_name)) {
    return null
  }
  const v = valorDoComando(e)
  if (typeof v === 'string') return v
  if (Array.isArray(v) && v.every(x => typeof x === 'string')) {
    return v.length >= 3 && /^-(l?c|command)$/i.test(v[1]) ? v[2] : v.join(' ')
  }
  return null
}

/**
 * Diretório de execução que a ferramenta informa (Antigravity `args.Cwd`; Gemini CLI `tool_input.dir_path`, ou `directory`
 * nas versões antigas), relativo a `cwd` quando não absoluto; sem ele vale `cwd`.
 */
function cwdDe(entrada: unknown, cwd: string, home: string): string {
  const e = entrada as EntradaHook
  const d = e?.toolCall?.args?.Cwd ?? e?.tool_input?.dir_path ?? e?.tool_input?.directory
  return typeof d === 'string' && d ? resolve(cwd, expandirHome(d, home)) : cwd
}

/** Caminhos tocados por ferramentas de edição de arquivo (Claude Edit/Write, Antigravity write_file/edit_file, Codex apply_patch). */
export function arquivosEditadosDe(entrada: unknown): string[] {
  const e = entrada as EntradaHook
  if (!e || typeof e !== 'object') return []
  if (e.toolCall?.name && /^(?:write_file|edit_file)$/i.test(e.toolCall.name)) {
    const p = e.toolCall.args?.Path
    return typeof p === 'string' && p ? [p] : []
  }
  if (e.tool_name && /^(?:Edit|Write|NotebookEdit|write_file|replace)$/i.test(e.tool_name)) {
    const p = e.tool_input?.file_path ?? e.tool_input?.notebook_path ?? e.tool_input?.path
    return typeof p === 'string' && p ? [p] : []
  }
  if (e.tool_name && /^(?:functions\.)?apply_patch$/i.test(e.tool_name)) {
    const patch = e.tool_input?.input ?? e.tool_input?.patch ?? e.input
    if (typeof patch !== 'string') return []
    return [...patch.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to):\s*(.+)$/gm)].map(m => m[1].trim()).filter(Boolean)
  }
  return []
}

const texto = (v: unknown): string => (typeof v === 'string' ? v : '')
/** Lista vira linha de comando; o apóstrofo vira aspas duplas para nada sair de dentro das simples. */
const linha = (v: unknown): string => {
  if (!Array.isArray(v) || !v.every(a => typeof a === 'string')) return texto(v)
  return v.map(a => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, '"')}'`)).join(' ')
}

/** Ferramenta MCP de teste ou de execução: o comando pedido como texto, a pasta e o arquivo; null = outra ferramenta. */
function chamadaMcp(entrada: EntradaHook) {
  const nome = TOOL_MCP.exec(entrada?.tool_name ?? '')
  if (!nome) return null
  const e = entrada?.tool_input ?? {}
  return {
    teste: nome[1] !== undefined,
    comando: [linha(e.command ?? e.cmd ?? e.bin ?? e.action), linha(e.args)].filter(Boolean).join(' '),
    pasta: texto(e.path) || texto(e.cwd),
    arquivo: texto(e.file),
  }
}

function responderNegado(ctx: Ctx, agente: 'claude' | 'codex' | 'antigravity' | 'gemini', mensagem: string): number {
  if (agente === 'claude') {
    ctx.err(mensagem)
    return 2
  }
  if (agente === 'antigravity' || agente === 'gemini') {
    ctx.out(JSON.stringify({ decision: 'deny', reason: mensagem }))
    return 0
  }
  // Codex trata exit 2 como falha e deixa passar: o veto é o JSON.
  ctx.out(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: mensagem } }),
  )
  return 0
}

/** agent-pool hook <claude|codex|antigravity|gemini>: lê o JSON do hook e responde no formato do agente. JSON ilegível libera. */
export async function hook(ctx: Ctx, args: string[]): Promise<number> {
  const t = textosPara(ctx.env)
  const agente = args[0]
  if (agente !== 'claude' && agente !== 'codex' && agente !== 'antigravity' && agente !== 'gemini') {
    throw new Uso(`${t.uso}: agent-pool hook <claude|codex|antigravity|gemini>`)
  }
  let entrada: EntradaHook = null
  try {
    entrada = JSON.parse(await ctx.stdin()) as EntradaHook
  } catch {
    return 0
  }
  const p = caminhos(ctx)
  const configDirs: string[] = []
  if (ctx.env.CLAUDE_CONFIG_DIR) configDirs.push(ctx.env.CLAUDE_CONFIG_DIR)
  try {
    for (const ct of carregar(p).pool.contas) if (ct.config) configDirs.push(ct.config)
  } catch {}

  for (const caminho of arquivosEditadosDe(entrada)) {
    if (!decidirArquivo({ caminho, home: ctx.home, configDirs, cwd: ctx.cwd }).permitir) {
      return responderNegado(ctx, agente, t.hookArquivoProtegido(caminho))
    }
  }

  const mcp = chamadaMcp(entrada)
  const comando = mcp ? mcp.comando : comandoDe(entrada)
  if (comando !== null) {
    // Ferramenta de teste é teste pelo nome: nada nos argumentos libera a suíte.
    const d: Decisao = mcp?.teste
      ? { permitir: false, motivo: 'teste' }
      : decidir({
          comando,
          reservaViva: temReservaViva(p, ctx.agora()),
          home: ctx.home,
          configDirs,
          cwd: mcp?.pasta ? resolve(ctx.cwd, expandirHome(mcp.pasta, ctx.home)) : cwdDe(entrada, ctx.cwd, ctx.home),
        })
    if (!d.permitir) {
      // O lançador não está no PATH dos agentes: a sugestão usa o caminho absoluto.
      const lancador = caminhoLancador(p.bin).replace(/\\/g, '/')
      // O Codex no Windows roda os comandos pelo PowerShell, mesmo quando a entrada não deixa ver.
      const prefixo = ehPowerShell(entrada) || (agente === 'codex' && process.platform === 'win32') ? '& ' : ''
      const mensagem =
        d.motivo === 'reserva'
          ? t.hookSemReserva(lancador, prefixo)
          : d.motivo === 'config'
            ? t.hookConfigNegada
            : d.motivo === 'arquivo'
              ? t.hookArquivoProtegido(d.trecho ?? comando)
              : mcp
                ? t.hookTesteMcp(lancador, mcp.pasta, mcp.arquivo, prefixo)
                : t.hookNegado(lancador, d.trecho ?? comando, prefixo)
      return responderNegado(ctx, agente, mensagem)
    }
  }
  if (agente === 'antigravity') ctx.out(JSON.stringify({ decision: 'allow' }))
  return 0
}
