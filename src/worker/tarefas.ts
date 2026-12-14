// Leitura de tarefa do Orca por dispatch (worker-show + task-list) com cache por dispatch no ciclo do worker.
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

async function lerJson<T>(orca: OrcaCli, args: string[]): Promise<{ code: number; doc: T } | null> {
  try {
    const r = await orca.run(args, { timeoutMs: TIMEOUT_MS })
    return { code: r.code, doc: JSON.parse(r.stdout) as T }
  } catch {
    return null
  }
}

/**
 * Consulta `worker-show` + `task-list` para os dispatches vivos, guardando o resultado por dispatch
 * para não chamar o CLI a cada ciclo. Erros transitórios do CLI não ficam no cache; dispatches que
 * saem da lista de vagas são podados.
 */
export function criarLeitorTarefas(orca: OrcaCli) {
  /** `TarefaOcupante` = resolvido; `null` = sem tarefa definitiva (sem taskId/runId ou dispatch_not_found). */
  const cache = new Map<string, TarefaOcupante | null>()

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
        if (cache.has(dispatch)) continue
        const r = await lerJson<WorkerShowDoc>(orca, ['orchestration', 'worker-show', '--dispatch', dispatch, '--json'])
        if (!r) continue
        if (r.doc?.ok === false) {
          if (r.doc.error?.code === 'dispatch_not_found') cache.set(dispatch, null)
          continue
        }
        if (r.code !== 0 || r.doc?.ok !== true || !r.doc.result) continue
        const res = r.doc.result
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
        const liveness = textoNaoVazio(res.liveness)?.toLowerCase() ?? null
        const morto = liveness !== null && LIVENESS_MORTO.has(liveness)
        const atividadeBruta = textoNaoVazio(res.activity)?.toLowerCase() ?? null
        const atividade = morto ? 'stopped' : atividadeBruta
        const estadoTerminal = textoNaoVazio(res.terminalState)?.toLowerCase() ?? null
        const terminalBruto = textoNaoVazio(res.terminal)
        const terminal = !morto && terminalBruto && !(estadoTerminal && TERMINAL_FECHADO.has(estadoTerminal)) ? terminalBruto : null
        cache.set(dispatch, { titulo, worktree: nomeWorktree(res.workspace), atividade, terminal })
      }

      const saida = new Map<string, TarefaOcupante>()
      for (const dispatch of ativos) {
        const t = cache.get(dispatch)
        if (t) saida.set(dispatch, t)
      }
      return saida
    },

    /** Remove o handle do terminal no cache quando o Orca confirma que ele não existe mais. */
    limparTerminal(terminal: string): void {
      for (const [id, tarefa] of cache) {
        if (tarefa?.terminal === terminal) cache.set(id, { ...tarefa, terminal: null })
      }
    },
  }
}
