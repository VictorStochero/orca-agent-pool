// Leitura de tarefa do Orca por dispatch (worker-show + task-list): cache só de titulo/worktree; worker-show relê atividade/liveness/terminal a cada coleta.
import type { OrcaCli } from '../core/tipos.ts'
import type { TarefaOcupante } from '../protocol.ts'

const TIMEOUT_MS = 20_000
const LIVENESS_MORTO = new Set(['dead', 'exited', 'stopped'])
const TERMINAL_FECHADO = new Set(['closed', 'exited', 'gone', 'missing', 'dead'])

type WorkerShowDoc = {
  ok?: boolean
  error?: { code?: string }
  result?: {
    taskId?: unknown
    runId?: unknown
    workspace?: unknown
    terminal?: unknown
    terminalState?: unknown
    activity?: unknown
    liveness?: unknown
  }
}

type TaskItem = { id?: unknown; status?: unknown; title?: unknown }
type TaskListDoc = {
  ok?: boolean
  result?: TaskItem[] | { tasks?: TaskItem[] }
}

/** Dados estáveis guardados em cache por dispatch; `ultimo` cobre falha transitória de `worker-show`. */
type EntradaCache = { titulo: string; worktree: string | null; ultimo: TarefaOcupante } | null

const textoNaoVazio = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

/** Último segmento do caminho em `<repoId>::<caminho>` (ou `<caminho>` direto), em POSIX e Windows. */
export function nomeWorktree(workspace: unknown): string | null {
  const bruto = textoNaoVazio(workspace)
  if (!bruto) return null
  const sep = bruto.indexOf('::')
  const caminho = (sep >= 0 ? bruto.slice(sep + 2) : bruto).trim().replace(/[\\/]+$/, '')
  if (!caminho) return null
  const partes = caminho.split(/[\\/]+/).filter(Boolean)
  return partes.at(-1) ?? null
}

function extrairTarefas(doc: TaskListDoc): TaskItem[] | null {
  if (doc.ok !== true || !doc.result) return null
  if (Array.isArray(doc.result)) return doc.result
  return Array.isArray(doc.result.tasks) ? doc.result.tasks : null
}

function estadoDinamico(res: NonNullable<WorkerShowDoc['result']>): { atividade: string | null; terminal: string | null } {
  const liveness = textoNaoVazio(res.liveness)?.toLowerCase() ?? null
  const morto = liveness !== null && LIVENESS_MORTO.has(liveness)
  const atividadeBruta = textoNaoVazio(res.activity)?.toLowerCase() ?? null
  const atividade = morto ? 'stopped' : atividadeBruta
  const estadoTerminal = textoNaoVazio(res.terminalState)?.toLowerCase() ?? null
  const terminalBruto = textoNaoVazio(res.terminal)
  const terminal = !morto && terminalBruto && !(estadoTerminal && TERMINAL_FECHADO.has(estadoTerminal)) ? terminalBruto : null
  return { atividade, terminal }
}

async function lerJson<T>(orca: OrcaCli, args: string[]): Promise<{ code: number; doc: T } | null> {
  try {
    const r = await orca.run(args, { timeoutMs: TIMEOUT_MS })
    return { code: r.code, doc: JSON.parse(r.stdout) as T }
  } catch {
    return null
  }
}

/**
 * Consulta `worker-show` + `task-list` para os dispatches vivos.
 * `titulo` e `worktree` ficam em cache por dispatch (sem repetir `task-list`); `worker-show` é relido
 * a cada coleta para atualizar `activity`, `liveness` e `terminal`. Dispatches que saem das vagas são podados.
 */
export function criarLeitorTarefas(orca: OrcaCli) {
  const cache = new Map<string, EntradaCache>()

  return {
    async coletar(dispatches: readonly string[]): Promise<ReadonlyMap<string, TarefaOcupante>> {
      const ativos = new Set(dispatches.filter(d => d !== '' && !d.startsWith('res-')))
      for (const id of [...cache.keys()]) if (!ativos.has(id)) cache.delete(id)

      // Lista de tarefas por runId reaproveitada entre workers da mesma run dentro desta coleta.
      const runs = new Map<string, Map<string, string> | null>()
      const tarefasDaRun = async (runId: string): Promise<Map<string, string> | null> => {
        if (runs.has(runId)) return runs.get(runId) ?? null
        const r = await lerJson<TaskListDoc>(orca, ['orchestration', 'task-list', '--run', runId, '--json'])
        const itens = r && r.code === 0 ? extrairTarefas(r.doc) : null
        if (!itens) {
          runs.set(runId, null)
          return null
        }
        const mapa = new Map<string, string>()
        for (const item of itens) {
          const id = textoNaoVazio(item.id)
          const titulo = textoNaoVazio(item.title)
          if (id && titulo) mapa.set(id, titulo)
        }
        runs.set(runId, mapa)
        return mapa
      }

      for (const dispatch of ativos) {
        const atual = cache.get(dispatch)
        if (atual === null) continue // definitivamente sem tarefa
        const r = await lerJson<WorkerShowDoc>(orca, ['orchestration', 'worker-show', '--dispatch', dispatch, '--json'])
        if (!r) continue
        if (r.doc?.ok === false) {
          if (r.doc.error?.code === 'dispatch_not_found') cache.set(dispatch, null)
          continue
        }
        if (r.code !== 0 || r.doc?.ok !== true || !r.doc.result) continue
        const res = r.doc.result
        const dinamico = estadoDinamico(res)
        if (atual) {
          const worktree = atual.worktree ?? nomeWorktree(res.workspace)
          cache.set(dispatch, { titulo: atual.titulo, worktree, ultimo: { titulo: atual.titulo, worktree, ...dinamico } })
          continue
        }
        const taskId = textoNaoVazio(res.taskId)
        const runId = textoNaoVazio(res.runId)
        if (!taskId || !runId) {
          cache.set(dispatch, null)
          continue
        }
        const titulos = await tarefasDaRun(runId)
        if (!titulos) continue // erro transitório no task-list: tenta de novo no próximo ciclo
        const titulo = titulos.get(taskId)
        if (!titulo) {
          cache.set(dispatch, null)
          continue
        }
        const worktree = nomeWorktree(res.workspace)
        cache.set(dispatch, { titulo, worktree, ultimo: { titulo, worktree, ...dinamico } })
      }

      const saida = new Map<string, TarefaOcupante>()
      for (const dispatch of ativos) {
        const entrada = cache.get(dispatch)
        if (entrada) saida.set(dispatch, entrada.ultimo)
      }
      return saida
    },

    /** Remove o handle do terminal do último estado em cache quando o Orca confirma que ele não existe mais. */
    limparTerminal(terminal: string): void {
      for (const [id, entrada] of cache) {
        if (entrada && entrada.ultimo.terminal === terminal) {
          cache.set(id, { ...entrada, ultimo: { ...entrada.ultimo, terminal: null } })
        }
      }
    },
  }
}
