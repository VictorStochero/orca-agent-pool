import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Paths } from '../paths.ts'

export const HISTORICO_MAX_BYTES = 512 * 1024

/** Um teste terminado. Nunca leva a linha de comando: pode ter segredo. */
export type Medida = {
  inicio: string
  esperaS: number
  execucaoS: number
  codigo: number
  projeto: string
  processos: number
  vagas: number
  teto: number
}

/** Acrescenta uma linha em state/historico.jsonl; cheio, ele vira historico.1.jsonl. Nunca lança. */
// shortcut: sem trava; dois testes rotacionando no mesmo instante podem perder o arquivo anterior.
export function registrarMedida(p: Paths, medida: Medida): void {
  const arquivo = join(p.state, 'historico.jsonl')
  try {
    mkdirSync(p.state, { recursive: true })
    if ((statSync(arquivo, { throwIfNoEntry: false })?.size ?? 0) > HISTORICO_MAX_BYTES)
      renameSync(arquivo, join(p.state, 'historico.1.jsonl'))
    appendFileSync(arquivo, `${JSON.stringify(medida)}\n`)
  } catch {
    // o registro é só estatística: o código do teste não muda por causa dele
  }
}
