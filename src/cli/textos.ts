import type { ErroValidacao } from '../core/config.ts'
import type { EventoFila } from '../core/fila/rodar.ts'
import { type Escolhida, TETO_SEGUNDA } from '../core/pool/escolha.ts'
import { textosComuns } from '../textos-comuns.ts'

type Palavras = { sem: string; ritmo: string; livre: string; zera: string; peso: string; modelo: string }
function descreverEscolha(e: Escolhida, w: Palavras): string {
  const zera = e.horas === null ? '' : `, ${w.zera} ${Math.round(e.horas)}h`
  const peso = e.peso === 1 ? '' : ` · ${w.peso} ${e.peso}`
  const modelo = e.modelo ? ` · ${w.modelo} ${e.modelo}` : ''
  if (e.semMedidor) return `${e.conta} (${w.sem})${peso}${modelo}`
  if (e.ritmo === null) return `${e.conta} (${e.livre}% ${w.livre}${zera})${modelo}`
  return `${e.conta} (${w.ritmo} ${e.ritmo.toFixed(1)} · ${e.livre}% ${w.livre}${zera})${peso}${modelo}`
}

const pt = {
  ajuda: `uso: agent-pool <comando>
  test [-- comando]                         roda o teste pela fila
  writer [--reserve <tag>]                  escolhe o escritor (e reserva a vaga)
  second --family <família do escritor>     escolhe a segunda opinião (de outra família)
  slot take <conta> <dono> | swap <prov> <dispatch> | release <dispatch> | free
  status [--json]   config get|set …   measure [conta]   doctor   hook <claude|codex|antigravity|gemini>
códigos: 0 ok, 2 uso inválido, 75 sem vaga ou espera esgotada`,
  uso: 'uso',
  vazio: '(vazio)',
  comando: 'comando',
  chave: 'chave',
  valor: 'valor',
  erro: 'erro',
  semanal: 'semanal',
  semLogin: 'sem login',
  semLoginCongelada: (acao?: string | null) =>
    `sem login → ${acao ? `${acao}; depois ` : ''}atualize a cota no Orca (o Orca parou de medir esta conta)`,
  semMedida: 'sem medida',
  naoConfigurada: 'não configurada nesta máquina',
  motivosNaoConfigurada: textosComuns.pt.motivosNaoConfigurada,
  inativa: 'inativa',
  nenhumaConta: 'nenhuma conta',
  fila: 'fila',
  rodando: 'rodando',
  aguardando: 'aguardando',
  parados: 'parados',
  modos: { banco: 'banco', projeto: 'projeto', global: 'global', ritmo: 'ritmo', ordem: 'ordem' } as Record<string, string>,
  emUso: 'em uso',
  livresRotulo: 'livres',
  reserva: 'reserva',
  liberada: 'liberada',
  falta: 'falta',
  lancador: 'lançador',
  contas: 'conta(s)',
  alteracoes: 'alteração(ões)',
  chaveDesconhecida: 'chave desconhecida',
  contaDesconhecida: 'conta desconhecida',
  esperavaPar: 'esperava chave=valor, veio',
  nomeInvalido: (s: string) => `nome inválido: ${s} (use letras, números, _ e -)`,
  semVaga: 'sem vaga',
  travaOcupada: 'reserva da máquina em andamento, espere e tente de novo',
  nenhumaApta: 'nenhuma conta apta (cota, vaga, login ou papel)',
  poucaMemoria: 'memória livre abaixo do mínimo',
  semSegunda: `sem segunda opinião apta (outra família, cota abaixo de ${TETO_SEGUNDA}%)`,
  reservaAusente: (s: string) => `reserva ${s} não existe (expirou?)`,
  motivos: { memoria: 'memória insuficiente', cheio: 'limite de vagas atingido', inativa: 'conta inativa' } as Record<string, string>,
  errosHook: textosComuns.pt.errosHook,
  config: textosComuns.pt.codigosConfig,
  stackAusente: 'Stack não detectada: use agent-pool test -- <comando de teste>',
  escolha: (e: Escolhida) =>
    descreverEscolha(e, { sem: 'sem medidor', ritmo: 'ritmo', livre: 'livre', zera: 'zera em', peso: 'peso', modelo: 'modelo' }),
  avisoFila: (ev: EventoFila): string => {
    switch (ev.codigo) {
      case 'aguardando':
        return `Aguardando fila ${ev.fila}`
      case 'aguardando_ram':
        return `Aguardando RAM livre: ${ev.livre.toFixed(1)} GB (mínimo ${ev.minimo} GB, fila.ram_min)`
      case 'ocupada':
        return `FILA OCUPADA — ${ev.fila} — rode de novo`
      case 'sem_stack':
        return pt.stackAusente
      case 'processos_ajustados':
        return ev.de === null
          ? `\`${ev.para}\` acrescentado (fila.processos)`
          : `\`${ev.de}\` reduzido para \`${ev.para}\` (fila.processos)`
      case 'falha_inicio':
        return `Não foi possível iniciar ${ev.comando}: ${ev.erro}`
      case 'tempos':
        return `Fila: espera ${ev.esperaS.toFixed(1)}s · execução ${ev.execucaoS.toFixed(1)}s`
    }
  },
  hookNegado: (lancador: string, trecho: string, prefixo = '') =>
    `Execute o trecho de teste pela fila: troque \`${trecho}\` por \`${prefixo}"${lancador}" test -- ${trecho}\` (se sair 75, espere e rode de novo).`,
  hookTesteMcp: (lancador: string, pasta: string, arquivo: string, prefixo = '') =>
    `Teste vai pela fila, não por esta ferramenta. Rode no terminal \`${prefixo}"${lancador}" test -- <comando de teste>\` (se sair 75, espere e rode de novo).${pasta && ` Pasta: \`${pasta}\`.`}${arquivo && ` Arquivo: \`${arquivo}\`.`}`,
  hookSemReserva: (lancador: string, prefixo = '') =>
    `\`worker-start\` sem reserva de vaga. Reserve num comando anterior, ou encadeie a reserva com \`&&\` antes do worker-start, sem pipe: \`${prefixo}"${lancador}" writer --reserve <tag>\` (escritor) ou \`${prefixo}"${lancador}" slot take <conta> res-<tag>\` e, depois do recibo do worker-start, \`${prefixo}"${lancador}" slot swap res-<tag> <dispatch>\`.`,
  hookConfigNegada:
    'Alteração da configuração do agent-pool bloqueada para agentes: ajuste pelo painel "Agent Pool" no Orca ou manualmente no terminal.',
  hookArquivoProtegido: (alvo: string) =>
    `Alteração bloqueada em arquivo protegido (${alvo}): permissões, hooks e configuração do agent-pool só podem ser alterados pelo usuário.`,
}

type Textos = { [K in keyof typeof pt]: (typeof pt)[K] }
const en: Textos = {
  ajuda: `usage: agent-pool <command>
  test [-- command]                        run tests through the queue
  writer [--reserve <tag>]                  choose a writer (and reserve a slot)
  second --family <writer's family>        choose a second opinion (from another family)
  slot take <account> <owner> | swap <reservation> <dispatch> | release <dispatch> | free
  status [--json]   config get|set …   measure [account]   doctor   hook <claude|codex|antigravity|gemini>
exit codes: 0 ok, 2 invalid usage, 75 no slot or wait timed out`,
  uso: 'usage',
  vazio: '(empty)',
  comando: 'command',
  chave: 'key',
  valor: 'value',
  erro: 'error',
  semanal: 'weekly',
  semLogin: 'not logged in',
  semLoginCongelada: acao => `not logged in → ${acao ? `${acao}; then ` : ''}refresh usage in Orca (Orca stopped measuring this account)`,
  semMedida: 'not measured',
  naoConfigurada: 'not set up on this machine',
  motivosNaoConfigurada: textosComuns.en.motivosNaoConfigurada,
  inativa: 'inactive',
  nenhumaConta: 'no accounts',
  fila: 'queue',
  rodando: 'running',
  aguardando: 'waiting',
  parados: 'stopped',
  modos: { banco: 'database', projeto: 'project', global: 'global', ritmo: 'pace', ordem: 'order' },
  emUso: 'in use',
  livresRotulo: 'free',
  reserva: 'reserve',
  liberada: 'released',
  falta: 'missing',
  lancador: 'launcher',
  contas: 'account(s)',
  alteracoes: 'change(s)',
  chaveDesconhecida: 'unknown key',
  contaDesconhecida: 'unknown account',
  esperavaPar: 'expected key=value, got',
  nomeInvalido: s => `invalid name: ${s} (use letters, numbers, _ and -)`,
  semVaga: 'no slot',
  travaOcupada: 'machine reservation in progress, wait and try again',
  nenhumaApta: 'no eligible account (quota, slot, login or role)',
  poucaMemoria: 'free memory below the minimum',
  semSegunda: `no eligible second opinion (another family, quota below ${TETO_SEGUNDA}%)`,
  reservaAusente: s => `reservation ${s} does not exist (expired?)`,
  motivos: { memoria: 'insufficient memory', cheio: 'slot limit reached', inativa: 'inactive account' },
  errosHook: textosComuns.en.errosHook,
  config: textosComuns.en.codigosConfig,
  stackAusente: 'Stack not detected: use agent-pool test -- <test command>',
  escolha: e => descreverEscolha(e, { sem: 'no meter', ritmo: 'pace', livre: 'free', zera: 'resets in', peso: 'weight', modelo: 'model' }),
  avisoFila: ev => {
    switch (ev.codigo) {
      case 'aguardando':
        return `Waiting for queue ${ev.fila}`
      case 'aguardando_ram':
        return `Waiting for free RAM: ${ev.livre.toFixed(1)} GB (minimum ${ev.minimo} GB, fila.ram_min)`
      case 'ocupada':
        return `QUEUE BUSY — ${ev.fila} — run again`
      case 'sem_stack':
        return en.stackAusente
      case 'processos_ajustados':
        return ev.de === null ? `\`${ev.para}\` added (fila.processos)` : `\`${ev.de}\` lowered to \`${ev.para}\` (fila.processos)`
      case 'falha_inicio':
        return `Could not start ${ev.comando}: ${ev.erro}`
      case 'tempos':
        return `Queue: waited ${ev.esperaS.toFixed(1)}s · ran ${ev.execucaoS.toFixed(1)}s`
    }
  },
  hookNegado: (lancador, trecho, prefixo = '') =>
    `Run the test part through the queue: replace \`${trecho}\` with \`${prefixo}"${lancador}" test -- ${trecho}\` (if it exits 75, wait and run again).`,
  hookTesteMcp: (lancador, pasta, arquivo, prefixo = '') =>
    `Tests go through the queue, not through this tool. Run in a terminal \`${prefixo}"${lancador}" test -- <test command>\` (if it exits 75, wait and run again).${pasta && ` Folder: \`${pasta}\`.`}${arquivo && ` File: \`${arquivo}\`.`}`,
  hookSemReserva: (lancador, prefixo = '') =>
    `\`worker-start\` without a slot reservation. Reserve in a previous command, or chain the reservation with \`&&\` before worker-start, without a pipe: \`${prefixo}"${lancador}" writer --reserve <tag>\` (writer) or \`${prefixo}"${lancador}" slot take <account> res-<tag>\` and, after the worker-start receipt, \`${prefixo}"${lancador}" slot swap res-<tag> <dispatch>\`.`,
  hookConfigNegada:
    'Changing agent-pool configuration is blocked for agents: update it in the "Agent Pool" panel in Orca or manually in a terminal.',
  hookArquivoProtegido: alvo =>
    `Modifying protected file (${alvo}) is blocked: permissions, hooks, and agent-pool configuration can only be changed by the user.`,
}

export const textos = { en, pt }
export const textosPara = (env: NodeJS.ProcessEnv): Textos => ((env.LC_ALL || env.LANG || '').toLowerCase().startsWith('pt') ? pt : en)

/** Ocupação de uma conta com rótulo: "1/3 em uso" (status) ou "2/3 livres" (slot free); em uso mostra também o que passa do limite. */
export function textoOcupacao(
  env: NodeJS.ProcessEnv,
  l: { total: number; livres: number; ocupadas: number },
  qual: 'emUso' | 'livres',
): string {
  const t = textosPara(env)
  if (l.total === 0) return `${l.ocupadas}/∞ ${t.emUso}` // sem limite: só a ocupação conta
  return qual === 'emUso' ? `${l.ocupadas}/${l.total} ${t.emUso}` : `${l.livres}/${l.total} ${t.livresRotulo}`
}

export const erroConfig = (env: NodeJS.ProcessEnv, erros: ErroValidacao[]): string => {
  const t = textosPara(env)
  return erros.map(e => `${e.chave}: ${t.config[e.codigo] ?? e.codigo}`).join('; ')
}

export const textoEscolha = (env: NodeJS.ProcessEnv, escolha: Escolhida): string => textosPara(env).escolha(escolha)
