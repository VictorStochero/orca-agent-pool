import type { Limite, Medida, OrcaCli } from '../tipos.ts'
import { percentual } from './percentual.ts'

export type CotaOrca = Omit<Medida, 'conta' | 'medidaTs'>

const SEM_LOGIN = /not (?:signed|logged) in|credentials not found|no .+sign-in|credentials.+not configured/i

// Comando que confere o login de um provedor do Orca.
const CONFERIR_LOGIN: Record<string, string> = { antigravity: 'agy models' }

type Metadados = { failureKind?: string; retryAtMs?: number }

function estadoDe(r: { status?: string; error?: string; usageMetadata?: Metadados }, temMedida: boolean): Medida['estado'] {
  if (r.status === 'ok') return temMedida ? 'ok' : 'sem_medida'
  const semLogin = r.usageMetadata?.failureKind === 'missing-credentials' || (typeof r.error === 'string' && SEM_LOGIN.test(r.error))
  return semLogin ? 'sem_login' : 'erro'
}

// O Orca grava retryAtMs = MAX_SAFE_INTEGER e para de medir a conta até o usuário atualizar a cota nele.
const congelada = (m?: Metadados) =>
  m?.failureKind === 'missing-credentials' && typeof m.retryAtMs === 'number' && m.retryAtMs >= Number.MAX_SAFE_INTEGER

const ts = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null)

type JanelaOrca = { usedPercent?: number; resetsAt?: number | null } | null

export async function medirOrca(orca: OrcaCli): Promise<Map<string, CotaOrca>> {
  let dados: { rateLimits?: Record<string, unknown> }
  try {
    const resposta = await orca.run(['account', 'list', '--json'])
    if (resposta.code !== 0) throw new Error()
    const envelope = JSON.parse(resposta.stdout)
    if (envelope.ok === false) throw new Error()
    dados = envelope.result ?? envelope
    if (!dados || typeof dados !== 'object') throw new Error()
  } catch {
    throw new Error('orca_usage_unavailable')
  }

  const medidas = new Map<string, CotaOrca>()
  for (const [chave, valor] of Object.entries(dados.rateLimits ?? {})) {
    if (!valor || typeof valor !== 'object' || !('provider' in valor)) continue
    const r = valor as {
      provider: string
      status?: string
      error?: string
      session?: JanelaOrca
      weekly?: JanelaOrca
      fableWeekly?: JanelaOrca
      monthly?: JanelaOrca
      buckets?: { group?: string; usedPercent?: number; windowMinutes?: number; resetsAt?: number | null }[]
      rateLimitResetCredits?: { availableCount?: number; nextExpiresAt?: number | null } | null
      usageMetadata?: Metadados
    }
    const ok = r.status === 'ok'
    const curta = ok ? percentual(r.session?.usedPercent) : null
    const longa = ok ? percentual(r.weekly?.usedPercent) : null
    // Um grupo só repete a linha da conta: só monta a lista com 2 ou mais.
    const grupos = new Map<string, Limite>()
    for (const b of ok && Array.isArray(r.buckets) ? r.buckets : []) {
      if (typeof b?.group !== 'string' || !b.group || (b.windowMinutes !== 300 && b.windowMinutes !== 10080)) continue
      const g = grupos.get(b.group) ?? { nome: b.group, curta: null, longa: null, resetCurtaTs: null, resetLongaTs: null }
      if (b.windowMinutes === 300) {
        g.curta = percentual(b.usedPercent)
        g.resetCurtaTs = ts(b.resetsAt)
      } else {
        g.longa = percentual(b.usedPercent)
        g.resetLongaTs = ts(b.resetsAt)
      }
      grupos.set(b.group, g)
    }
    const limites: Limite[] = grupos.size >= 2 ? [...grupos.values()] : []
    const fable = ok ? percentual(r.fableWeekly?.usedPercent) : null
    if (fable !== null && !limites.some(l => l.nome.toLowerCase() === 'fable'))
      limites.push({ nome: 'Fable', curta: null, longa: fable, resetCurtaTs: null, resetLongaTs: ts(r.fableWeekly?.resetsAt) })
    const mensalPct = ok ? percentual(r.monthly?.usedPercent) : null
    const mensal = mensalPct === null ? undefined : { pct: mensalPct, resetTs: ts(r.monthly?.resetsAt) }
    const disp = ok ? r.rateLimitResetCredits?.availableCount : undefined
    const creditosReset =
      typeof disp === 'number' && Number.isInteger(disp) && disp > 0
        ? { disponiveis: disp, proximoVenceTs: ts(r.rateLimitResetCredits?.nextExpiresAt) }
        : undefined
    const provedor = r.provider || chave
    const estado = estadoDe(r, curta !== null || longa !== null || mensal !== undefined || limites.length > 0)
    const acao = CONFERIR_LOGIN[provedor]
    medidas.set(provedor, {
      curta,
      longa,
      ...(limites.length ? { limites } : {}),
      ...(mensal ? { mensal } : {}),
      ...(creditosReset ? { creditosReset } : {}),
      resetCurtaTs: ok ? ts(r.session?.resetsAt) : null,
      resetLongaTs: ok ? ts(r.weekly?.resetsAt) : null,
      estado,
      ...(estado === 'sem_login' && congelada(r.usageMetadata) && { erro: 'orca_congelada', ...(acao && { acao }) }),
    })
  }
  return medidas
}
