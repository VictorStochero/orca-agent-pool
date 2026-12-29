import { existsSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { nomeDoExecutavel as base, semAtribuicoes } from '../executavel.ts'
import { expandirHome, paths } from '../paths.ts'

/** `reservaViva`: há reserva `res-` pendente; ausente = true (quem não checa não bloqueia `worker-start`). */
export type Entrada = { comando: string; reservaViva?: boolean; home?: string; configDirs?: string[]; cwd?: string }
/** `trecho`: a parte do comando negada, para o CLI montar a sugestão; `motivo`: teste fora da fila, `worker-start` sem reserva, `config set` ou arquivo protegido. */
export type Decisao = { permitir: boolean; trecho?: string; motivo?: 'teste' | 'reserva' | 'config' | 'arquivo' }

type Negado = { trecho: string; motivo: 'teste' | 'reserva' | 'config' | 'arquivo' }

const SEPARADORES = new Set([';', '&', '|', '\n', '\r'])
const SHELLS = /^(bash|sh|zsh|pwsh|powershell)$/
const BUSCA = /^(grep|egrep|fgrep|rg|findstr|select-string)$/
const SO_LISTA = /--(list-tests|collect-only|listTests)\b|\bvitest\s+list\b/
const MUTADORES = new Set([
  'rm',
  'unlink',
  'shred',
  'truncate',
  'chmod',
  'chown',
  'touch',
  'install',
  'tee',
  'ln',
  'dd',
  'remove-item',
  'ri',
  'del',
  'erase',
  'clear-content',
  'clc',
  'set-content',
  'sc',
  'out-file',
  'add-content',
  'ac',
  'mv',
  'move-item',
  'mi',
  'ren',
  'rename-item',
])
const MOVE = new Set(['mv', 'move-item', 'mi', 'ren', 'rename-item'])
/** Apagam ou movem o alvo: apontar para a pasta-mãe de um arquivo protegido também some com ele. */
const REMOVEM = new Set(['rm', 'unlink', 'shred', 'remove-item', 'ri', 'del', 'erase', ...MOVE])
/** Último argumento (ou `-t`) é o destino; em pasta o arquivo cai dentro dela com o nome da origem. */
const COPIA = new Set(['cp', 'copy-item', 'cpi', 'install', 'mv', 'move-item', 'mi'])
const MUDA_DIRETORIO = /^(?:cd|chdir|pushd|set-location|sl)$/
const INTERPRETADORES = /^(?:python[\d.]*|py|node|bun|deno|ruby|php|pwsh|powershell)$/
const ESCRITA_INLINE =
  /\b(?:write|writeFile|writeFileSync|copyFile|copyFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|rename|renameSync|replace|truncate|truncateSync|dump|shutil|file_put_contents|chmod|Set-Content|Out-File|Add-Content|Remove-Item|Move-Item|Copy-Item|Clear-Content)\b|open\s*\([^)]*,\s*['"][wa+]/i

function realpathSeguro(alvo: string): string {
  try {
    if (existsSync(alvo)) return realpathSync(alvo)
    const pai = dirname(alvo)
    if (existsSync(pai)) return resolve(realpathSync(pai), basename(alvo))
  } catch {}
  return alvo
}

function normalizarComparacao(p: string): string {
  const s = p.replace(/\\/g, '/')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

function resolverCaminho(raw: string, home: string, cwd?: string): string {
  let s = raw.trim().replace(/^["']|["']$/g, '')
  s = s.replace(/^(?:\$\{?(?:HOME|USERPROFILE)\}?|%USERPROFILE%)(?=[\\/]|$)/i, home)
  s = expandirHome(s, home)
  const abs = /^(?:\/|[A-Za-z]:[/\\]|\\\\)/.test(s) ? resolve(s) : resolve(cwd ?? home, s)
  return normalizarComparacao(realpathSeguro(abs))
}

function alvosProtegidos(home: string, configDirs: string[] = []): Set<string> {
  const p = paths(home)
  const lista = [
    p.config,
    join(p.bin, 'agent-pool'),
    join(p.bin, 'agent-pool.cmd'),
    join(home, '.claude', 'settings.json'),
    join(home, '.claude', 'settings.local.json'),
    join(home, '.codex', 'hooks.json'),
    join(home, '.codex', 'config.toml'),
    join(home, '.gemini', 'config', 'hooks.json'),
    join(home, '.gemini', 'settings.json'),
  ]
  for (const dir of configDirs) {
    if (!dir) continue
    const d = expandirHome(dir, home)
    lista.push(join(d, 'settings.json'), join(d, 'settings.local.json'), join(d, 'hooks.json'), join(d, 'config.toml'))
  }
  return new Set(lista.map(item => normalizarComparacao(realpathSeguro(resolve(item)))))
}

/**
 * Informa se `caminho` aponta (diretamente ou por symlink) para configuração/hook/lançador protegido.
 * `comPai`: vale também a pasta que contém um protegido (`rm -rf ~/.claude`, `mv ~/.agents x`).
 */
export function ehArquivoProtegido(caminho: string, home: string, configDirs: string[] = [], cwd?: string, comPai = false): boolean {
  if (!caminho || !home) return false
  const alvo = resolverCaminho(caminho, home, cwd)
  const protegidos = alvosProtegidos(home, configDirs)
  if (protegidos.has(alvo)) return true
  const raiz = `${alvo.replace(/\/+$/, '')}/`
  if (comPai && [...protegidos].some(p => p.startsWith(raiz))) return true
  const homeNorm = normalizarComparacao(realpathSeguro(resolve(home))).replace(/\/$/, '')
  const esc = homeNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${esc}/\\.claude-[^/]+(?:/settings(?:\\.local)?\\.json${comPai ? '|' : ''})$`).test(alvo)
}

/** Valida edição direta de arquivo (Edit, Write, write_file, edit_file, apply_patch). */
export function decidirArquivo(e: { caminho: string; home: string; configDirs?: string[]; cwd?: string }): Decisao {
  return ehArquivoProtegido(e.caminho, e.home, e.configDirs, e.cwd)
    ? { permitir: false, trecho: e.caminho, motivo: 'arquivo' }
    : { permitir: true }
}

/** Alvos de redirecionamento de saída (`>`, `>>`, `>|`, `1>`, `&>`) fora de aspas. */
function alvosRedirecionamento(s: string): string[] {
  const out: string[] = []
  let aspa = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (aspa) {
      if (c === '\\' && aspa === '"') i++
      else if (c === aspa) aspa = ''
      continue
    }
    if (c === '"' || c === "'") {
      aspa = c
      continue
    }
    if (c === '>') {
      if (s[i + 1] === '>' || s[i + 1] === '|') i++
      else if (s[i + 1] === '&') {
        if (/\d/.test(s[i + 2] ?? '')) continue
        i++
      }
      let j = i + 1
      while (j < s.length && /\s/.test(s[j])) j++
      let tok = ''
      let a = ''
      while (j < s.length) {
        const ch = s[j]
        if (a) {
          if (ch === a) a = ''
          else tok += ch
        } else if (ch === '"' || ch === "'") a = ch
        else if (/[\s;|&<>]/.test(ch)) break
        else tok += ch
        j++
      }
      if (tok) out.push(tok)
      i = j - 1
    }
  }
  return out
}

function argumentosNaoFlag(args: string[]): string[] {
  return args.filter(a => a && !a.startsWith('-'))
}

function origensEDestino(args: string[]): { origens: string[]; destino?: string } {
  const origens: string[] = []
  let destino: string | undefined
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if ((a === '-t' || a === '--target-directory' || /^-destination$/i.test(a)) && args[i + 1]) destino = args[++i]
    else if (a.startsWith('--target-directory=')) destino = a.slice('--target-directory='.length)
    else if (a && !a.startsWith('-')) origens.push(a)
  }
  if (destino === undefined && origens.length >= 2) destino = origens.pop()
  return { origens, destino }
}

/** Arquivos que a cópia/movimento grava: o próprio destino, ou `destino/<nome da origem>` quando o destino é pasta. */
function alvosDaCopia(origens: string[], destino: string, home: string, cwd?: string): string[] {
  let pasta = /[/\\]$/.test(destino)
  try {
    pasta ||= statSync(resolverCaminho(destino, home, cwd)).isDirectory()
  } catch {}
  if (!pasta) return [destino]
  return origens.map(o => `${destino.replace(/[/\\]+$/, '')}/${o.split(/[/\\]/).filter(Boolean).pop() ?? ''}`)
}

function candidatosInline(trecho: string): string[] {
  const achados = trecho.match(/(?:~|(?:\$\{?(?:HOME|USERPROFILE)\}?|%USERPROFILE%)|\/|[A-Za-z]:[/\\])[^\s"'`;|&<>()]+/g) ?? []
  const relativos = trecho.match(/\.(?:agents|claude(?:-[^/\s"'`]+)?|codex|gemini)\/[^\s"'`;|&<>()]+/g) ?? []
  const citaHome = /\b(?:homedir|expanduser|HOME|USERPROFILE)\b/i.test(trecho)
  return [...achados, ...relativos, ...(citaHome ? relativos.map(r => `~/${r}`) : [])]
}

// shortcut: o hook lê só o texto do comando; variável de shell (`f=~/.claude/x; > $f`), glob (`rm ~/.claude/*`), script em arquivo e
// interpretador sem `-c`/`-e` escapam, então a trava é best-effort contra descuido, não fronteira; trocar por um parser de shell real se virar fronteira.
function escreveEmArquivoProtegido(trecho: string, t: string[], e: string, home: string, configDirs: string[], cwd?: string): boolean {
  const protegido = (a: string, comPai = false) => ehArquivoProtegido(a, home, configDirs, cwd, comPai)
  if (alvosRedirecionamento(trecho).some(a => protegido(a))) return true
  const args = t.slice(1)
  const { origens, destino } = origensEDestino(args)
  if (MUTADORES.has(e)) {
    const alvos = e === 'dd' ? args.filter(a => a.startsWith('of=')).map(a => a.slice(3)) : argumentosNaoFlag(args)
    if (alvos.some(a => protegido(a))) return true
    if (REMOVEM.has(e) && (MOVE.has(e) ? origens : alvos).some(a => protegido(a, true))) return true
  }
  if (COPIA.has(e) && destino !== undefined && alvosDaCopia(origens, destino, home, cwd).some(a => protegido(a))) return true
  if ((e === 'sed' || e === 'perl') && args.some(a => /^-[^-]*i/.test(a) || a.startsWith('--in-place'))) {
    if (argumentosNaoFlag(args).some(a => ehArquivoProtegido(a, home, configDirs, cwd))) return true
  }
  if (e === 'jq' && args.some(a => a === '-i' || a === '--in-place')) {
    if (argumentosNaoFlag(args).some(a => ehArquivoProtegido(a, home, configDirs, cwd))) return true
  }
  if (INTERPRETADORES.test(e) && ESCRITA_INLINE.test(trecho)) {
    if (candidatosInline(trecho).some(a => ehArquivoProtegido(a, home, configDirs, cwd))) return true
  }
  return false
}

/** Divide em trechos nos separadores fora de aspas. */
function trechos(s: string): { texto: string; separador: string }[] {
  const saida: { texto: string; separador: string }[] = []
  let atual = ''
  let aspa = ''
  let substituicao = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (aspa) {
      if (c === '\\' && aspa === '"') atual += c + (s[++i] ?? '')
      else {
        if (c === aspa) aspa = ''
        atual += c
      }
    } else if (c === '"' || c === "'") {
      aspa = c
      atual += c
    } else if (c === '$' && s[i + 1] === '(') {
      substituicao++
      atual += c + s[++i]
    } else if (c === ')' && substituicao > 0) {
      substituicao--
      atual += c
    } else if (!substituicao && SEPARADORES.has(c) && !(c === '&' && (s[i - 1] === '>' || s[i + 1] === '>'))) {
      const separador = (c === '&' || c === '|') && s[i + 1] === c ? c + s[++i] : c
      saida.push({ texto: atual.trim(), separador })
      atual = ''
    } else atual += c
  }
  saida.push({ texto: atual.trim(), separador: '' })
  return saida
}

/** Palavras do trecho sem as aspas. */
function palavras(s: string): string[] {
  const out: string[] = []
  let atual = ''
  let aspa = ''
  let aberta = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (aspa) {
      if (c === aspa) aspa = ''
      else if (c === '\\' && aspa === '"' && /["\\$`]/.test(s[i + 1] ?? '')) atual += s[++i]
      else atual += c
    } else if (c === '"' || c === "'") {
      aspa = c
      aberta = true
    } else if (/\s/.test(c)) {
      if (atual || aberta) out.push(atual)
      atual = ''
      aberta = false
    } else atual += c
  }
  if (atual || aberta) out.push(atual)
  return out
}

/** Corpos de $(...) e `...` fora de aspas simples (a análise do trecho não os vê); crase sem par vale até o fim do trecho. */
function substituicoes(s: string): string[] {
  const sem = s.replace(/'[^']*'/g, "''")
  return [...sem.matchAll(/\$\(([^)]*)\)|`([^`]*)`?/g)].map(m => m[1] ?? m[2])
}

/** Opções antes do subcomando (`artisan --env=testing test`, `composer -d api test`) não mudam o que roda. */
function semOpcoes(args: string[]): string[] {
  let i = 0
  while (args[i]?.startsWith('-')) i += /^(--env|-d|--working-dir|--timeout)$/.test(args[i]) ? 2 : 1
  return args.slice(i)
}

/** O trecho (já em palavras, sem atribuições) roda teste ou mexe no banco de teste? */
function ehTeste(t: string[]): boolean {
  let i = 0
  while (['npx', 'bunx', 'time', 'nohup', 'sudo', 'command'].includes(base(t[i] ?? ''))) i++
  if (['uv', 'poetry', 'pipenv'].includes(base(t[i] ?? '')) && t[i + 1] === 'run') i += 2
  else if (base(t[i] ?? '') === 'pnpm' && ['exec', 'dlx'].includes(t[i + 1])) i += 2
  else if (base(t[i] ?? '') === 'bundle' && t[i + 1] === 'exec') i += 2
  const programa = base(t[i] ?? '')
  let args = t.slice(i + 1)
  const teste = /^test(:[\w:-]+)?$/
  if (['pytest', 'py.test', 'vitest', 'jest', 'rspec', 'phpunit', 'pest', 'paratest'].includes(programa)) return true
  if (programa === 'cargo') return args[0] === 'test' || args[0] === 'nextest'
  if (['go', 'dotnet'].includes(programa)) return args[0] === 'test'
  if (programa === 'artisan') return ehTeste(['php', 'artisan', ...args])
  // Invólucros de container: o teste está em algum sufixo (`docker compose exec app php artisan test`).
  if (['docker', 'docker-compose', 'podman', 'ddev'].includes(programa)) return args.some((_, k) => ehTeste(args.slice(k)))
  if (['npm', 'pnpm'].includes(programa) && args[0] === 't') return true
  if (['sail', 'lerd', 'herd', 'valet'].includes(programa)) return args[0] === 'test' || args[0] === 'pest' || ehTeste(args)
  if (programa === 'composer') {
    const [sub = '', ...resto] = semOpcoes(args)
    if (sub === 'exec') return ehTeste(semOpcoes(resto))
    return teste.test(sub === 'run' || sub === 'run-script' ? (semOpcoes(resto)[0] ?? '') : sub)
  }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(programa)) return teste.test(args[0] === 'run' ? (args[1] ?? '') : (args[0] ?? ''))
  const resto = args.join(' ')
  if (programa === 'php') {
    while (args[0]?.startsWith('-d')) args = args.slice(args[0] === '-d' ? 2 : 1)
    if (/(^|\/)(pest|phpunit|paratest)$/.test(args[0] ?? '')) return true
    if (!/artisan$/.test(args[0] ?? '')) return false
    const sub = semOpcoes(args.slice(1))[0] ?? ''
    if (sub === 'test') return true
    const banco = /^(migrate(:[\w-]+)?|db:(wipe|seed))$/.test(sub)
    return (
      banco && (/--env(=|\s+)testing(\s|$)/.test(resto) || /--database(=|\s+)([\w.-]*[_.-])?test(ing)?([_.-][\w.-]*)?(\s|$)/.test(resto))
    )
  }
  if (/^python[\d.]*$|^py$/.test(programa)) {
    if (args[0] === '-m') return args[1] === 'pytest' || args[1] === 'unittest'
    if (!/manage\.py$/.test(args[0] ?? '')) return false
    return args[1] === 'test' || (/^(migrate|flush)$/.test(args[1] ?? '') && /--settings(=|\s+)[\w.]*test[\w.]*(\s|$)/.test(resto))
  }
  return false
}

/** Trecho sem agrupamento `( … )` / `{ …; }`, crase nem espaço nas pontas: não mudam o que roda. */
const semPontas = (t: string): string => t.replace(/^[({`\s]+/, '').replace(/[)}`\s]+$/, '')

/** Palavras do trecho sem agrupamento `( … )` / `{ …; }`, crase nas pontas, `VAR=x` nem `env`: não mudam o que roda. */
function comando(trecho: string): string[] {
  // A crase não segura o corte (sem par, desligaria o resto do comando): o separador dentro dela corta e a ponta sai aqui.
  let t = palavras(trecho).map(semPontas).filter(Boolean)
  for (;;) {
    t = semAtribuicoes(t)
    if (base(t[0] ?? '') !== 'env') break
    t = t.slice(1)
    while (t.length && t[0].startsWith('-')) t = t.slice(1)
  }
  return t
}

/** Sucesso do trecho implica sucesso da reserva, inclusive atribuição cujo código é o da substituição. */
function reserva(texto: string): boolean {
  const partes = trechos(texto)
  if (partes.some(p => p.separador !== '' && p.separador !== '&&')) return false
  return partes.some(({ texto: trecho }) => {
    if (/^[A-Za-z_]\w*=(?:"?\$\([\s\S]*\)"?|`[^`]*`)\s*$/.test(trecho)) {
      const subs = substituicoes(trecho)
      return subs.length === 1 && reserva(subs[0])
    }
    const t = comando(trecho)
    if (base(t[0] ?? '') !== 'agent-pool') return false
    return (t[1] === 'writer' && t.includes('--reserve')) || (t[1] === 'slot' && t[2] === 'take' && /^res-/.test(t[4] ?? ''))
  })
}

function primeiroNegado(texto: string, reservaViva: boolean, home?: string, configDirs: string[] = [], cwdInicial?: string): Negado | null {
  let encadeada = false
  let anterior = ''
  let cwd = cwdInicial
  for (const { texto: trecho, separador } of trechos(texto)) {
    if (anterior !== '&&') encadeada = false
    const temReserva = reservaViva || encadeada
    for (const sub of substituicoes(trecho)) {
      const x = primeiroNegado(sub, temReserva, home, configDirs, cwd)
      if (x) return x
    }
    encadeada = separador === '&&' && (encadeada || (!['|', '||'].includes(anterior) && reserva(trecho)))
    anterior = separador
    const t = comando(trecho)
    if (!t.length) continue
    const e = base(t[0])
    // `cd` ligado por `&&`/`;`/`||` vale como cwd dos trechos seguintes (`cd ~/.claude || exit; echo {} > settings.json`);
    // logo após o `||` só roda se o cd falhou, e negar a mais ali é inofensivo.
    if (home && MUDA_DIRETORIO.test(e) && ['&&', ';', '\n', '||'].includes(separador)) {
      const dir = argumentosNaoFlag(t.slice(1))[0] ?? '~'
      if (dir !== '-') cwd = resolverCaminho(dir, home, cwd)
      continue
    }
    if (e === 'agent-pool' && t[1] === 'config' && t[2] === 'set') return { trecho: semPontas(trecho), motivo: 'config' }
    if (home && escreveEmArquivoProtegido(trecho, t, e, home, configDirs, cwd)) return { trecho: semPontas(trecho), motivo: 'arquivo' }
    if (e === 'agent-pool' && t[1] === 'test') continue
    if (BUSCA.test(e)) continue
    if (SHELLS.test(e)) {
      const k = t.findIndex((a, n) => n > 0 && /^-(l?c|command)$/i.test(a))
      if (k > 0 && t[k + 1] !== undefined) {
        const x = primeiroNegado(t[k + 1], temReserva, home, configDirs, cwd)
        if (x) return x
        continue
      }
    }
    if (
      !temReserva &&
      /^orca(-ide|-dev)?$/.test(e) &&
      t[1] === 'orchestration' &&
      t[2] === 'worker-start' &&
      !t.some(a => a === '--help' || a === '-h')
    ) {
      // shortcut: sem consultar o Orca, send não revela dispatch novo; o agente reaberto conta vaga ao abrir a sessão (agente vivo).
      return { trecho: semPontas(trecho), motivo: 'reserva' }
    }
    if (SO_LISTA.test(trecho)) continue
    // `pip install pytest` e afins não rodam teste
    if (
      /^(pip3?|uv|poetry|pipenv|npm|pnpm|yarn|bun|composer)$/.test(e) &&
      /^(install|add|i|ci|sync|remove|uninstall|require)$/.test(t[1] ?? '')
    )
      continue
    if (ehTeste(t)) return { trecho: semPontas(trecho), motivo: 'teste' }
  }
  return null
}

/**
 * Apaga o corpo de `cat`/`tee` com heredoc de delimitador entre aspas (`<<'EOF'`): o shell não o expande, é texto
 * (mensagem de commit, corpo de PR, arquivo) e não comando. A linha do delimitador e as seguintes ficam.
 * Heredoc sem aspas continua analisado (nele a substituição de comando roda); com pipe depois do `<<`, o corpo pode ir a um shell.
 */
function semCorpoDeHeredoc(texto: string): string {
  const saida: string[] = []
  let delimitador: string | null = null
  for (const linha of texto.split('\n')) {
    if (delimitador !== null) {
      if (linha.trim() !== delimitador) continue
      delimitador = null
    }
    saida.push(linha)
    const m = /\b(?:cat|tee)\b[^<\n]*<<-?\s*(["'])(\w+)\1/.exec(linha)
    if (m && !linha.slice(m.index + m[0].length).includes('|')) delimitador = m[2]
  }
  return saida.join('\n')
}

/** Teste fora de `agent-pool test`, `worker-start` sem reserva, `config set` e escrita em arquivo protegido são negados. */
export function decidir(e: Entrada): Decisao {
  const texto = semCorpoDeHeredoc(e.comando.replace(/\r\n/g, '\n'))
  const negado = primeiroNegado(texto, e.reservaViva ?? true, e.home, e.configDirs, e.cwd)
  return negado ? { permitir: false, ...negado } : { permitir: true }
}
