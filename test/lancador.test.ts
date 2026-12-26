import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { after, describe, it } from 'node:test'
import { argsLancador, arquivosLancador, estadoLancador, instalarLancador, lancadorEsperado } from '../src/core/lancador.ts'

const raizes: string[] = []
const novo = () => {
  const d = mkdtempSync(join(tmpdir(), 'lancador-'))
  raizes.push(d)
  return join(d, 'bin')
}
after(() => {
  for (const d of raizes) rmSync(d, { recursive: true, force: true })
})

describe('instalarLancador', () => {
  it('sh executa o CLI com o runtime do Orca', () => {
    const bin = novo()
    instalarLancador(bin, 'C:\\Usuario\\x\\AppData\\Local\\Programs\\orca\\Orca.exe', 'C:\\p\\src\\cli\\main.ts', 'linux')
    const sh = readFileSync(join(bin, 'agent-pool'), 'utf8')
    assert.match(sh, /^#!\/bin\/sh\n/)
    assert.match(
      sh,
      /ELECTRON_RUN_AS_NODE=1 exec "C:\/Usuario\/x\/AppData\/Local\/Programs\/orca\/Orca\.exe" "C:\/p\/src\/cli\/main\.ts" "\$@"/,
    )
    assert.equal(existsSync(join(bin, 'agent-pool.cmd')), false)
    if (process.platform !== 'win32') assert.ok(statSync(join(bin, 'agent-pool')).mode & 0o100)
  })
  it('cmd no Windows, com o mesmo caminho do Orca', () => {
    const bin = novo()
    instalarLancador(bin, 'C:\\Orca\\Orca.exe', 'C:\\p\\src\\cli\\main.ts', 'win32')
    const cmd = readFileSync(join(bin, 'agent-pool.cmd'), 'utf8')
    assert.match(
      cmd,
      /^@echo off\r\nif not exist "C:\\p\\src\\cli\\main\.ts" \(\r\n {2}echo agent-pool: [^\r\n()]+ 1>&2\r\n {2}exit \/b 1\r\n\)\r\n/,
    )
    assert.ok(
      cmd.endsWith(
        'setlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"C:\\Orca\\Orca.exe" "C:\\p\\src\\cli\\main.ts" %*\r\nexit /b %ERRORLEVEL%\r\n',
      ),
    )
    assert.match(readFileSync(join(bin, 'agent-pool'), 'utf8'), /"C:\/Orca\/Orca\.exe"/)
  })
  it('sem Orca achado cai no node do PATH', () => {
    const bin = novo()
    instalarLancador(bin, null, '/p/src/cli/main.ts', 'win32')
    assert.match(readFileSync(join(bin, 'agent-pool'), 'utf8'), /exec node "\/p\/src\/cli\/main\.ts" "\$@"/)
    assert.ok(readFileSync(join(bin, 'agent-pool.cmd'), 'utf8').endsWith('node "/p/src/cli/main.ts" %*\r\nexit /b %ERRORLEVEL%\r\n'))
  })
  it('sem os arquivos do plugin avisa e sai 1 (o hook não fica mudo nem trava o agente)', () => {
    const bin = novo()
    const win = process.platform === 'win32'
    instalarLancador(bin, null, join(bin, 'sumiu', 'main.ts'), process.platform)
    const r = win
      ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', join(bin, 'agent-pool.cmd'), 'hook', 'claude'], { encoding: 'utf8' })
      : spawnSync('sh', [join(bin, 'agent-pool'), 'hook', 'claude'], { encoding: 'utf8' })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /plugin files not found/)
  })
  it('regravar troca o conteúdo e recusa caminho com aspas', () => {
    const bin = novo()
    instalarLancador(bin, '/a/Orca', '/p/cli.mjs', 'linux')
    instalarLancador(bin, '/b/Orca', '/p/cli.mjs', 'linux')
    assert.match(readFileSync(join(bin, 'agent-pool'), 'utf8'), /"\/b\/Orca"/)
    assert.throws(() => instalarLancador(bin, '/a"b', '/p/cli.mjs', 'linux'))
  })
})

describe('lançador quando o Orca roda o plugin pelo orca-runtime', () => {
  // Simula Linux com arquivos reais: no Windows a pasta temporária vem com `\`, que as funções posix não separam.
  const novoPosix = () => novo().replaceAll('\\', '/')
  const instalacao = (comElectron: boolean) => {
    const bin = novoPosix()
    const raiz = posix.join(posix.dirname(bin), 'Orca')
    const runtime = posix.join(raiz, 'resources', 'runtime', 'bun-aot', 'orca-runtime')
    const electron = posix.join(raiz, 'orca-ide')
    mkdirSync(posix.dirname(runtime), { recursive: true })
    writeFileSync(runtime, '')
    writeFileSync(posix.join(raiz, 'resources', 'app.asar'), '')
    if (comElectron) writeFileSync(electron, '')
    return { bin, runtime, electron }
  }
  const gravar = (bin: string, execPath: string) => instalarLancador(...argsLancador(bin, '/p', execPath, 'linux'))
  const conferir = (bin: string, execPath: string) => estadoLancador(lancadorEsperado(bin, '/p', execPath, 'linux'))

  it('chama o Electron da mesma instalação', () => {
    const { bin, runtime, electron } = instalacao(true)
    assert.equal(argsLancador(bin, '/p', runtime, 'linux')[1], electron)
  })
  it('sem Electron ao lado usa o node do PATH', () => {
    const { bin, runtime } = instalacao(false)
    assert.equal(argsLancador(bin, '/p', runtime, 'linux')[1], null)
  })
  it('Electron direto e node seguem como antes', () => {
    assert.equal(argsLancador('bin', '/p', '/opt/Orca/orca-ide', 'linux')[1], '/opt/Orca/orca-ide')
    assert.equal(argsLancador('bin', '/p', '/usr/bin/node', 'linux')[1], null)
  })
  it('instala por um processo e confere por outro: ok', () => {
    for (const comElectron of [true, false]) {
      const { bin, runtime, electron } = instalacao(comElectron)
      const processos = [runtime, '/usr/bin/node', ...(comElectron ? [electron] : [])]
      for (const instala of processos.filter(p => p !== '/usr/bin/node')) {
        gravar(bin, instala)
        for (const confere of processos) assert.equal(conferir(bin, confere), 'ok', `${instala} -> ${confere}`)
      }
    }
  })
  it('lançador antigo com o orca-runtime fica desatualizado em qualquer processo', () => {
    const { bin, runtime, electron } = instalacao(true)
    instalarLancador(bin, runtime, join('/p', 'src', 'cli', 'main.ts'), 'linux')
    for (const p of [runtime, electron, '/usr/bin/node']) assert.equal(conferir(bin, p), 'desatualizado', p)
  })
  it('node não aceita o Electron gravado que sumiu', () => {
    const { bin, runtime, electron } = instalacao(true)
    gravar(bin, runtime)
    rmSync(electron)
    assert.equal(conferir(bin, '/usr/bin/node'), 'desatualizado')
  })
  describe('node recusa o que está gravado e não é o Electron do Orca', () => {
    const arquivo = (...partes: string[]) => {
      const f = posix.join(...partes)
      mkdirSync(posix.dirname(f), { recursive: true })
      writeFileSync(f, '')
      return f
    }
    const recusa = (monta: (raiz: string) => string) => () => {
      const bin = novoPosix()
      arquivo(posix.dirname(bin), 'Orca', 'resources', 'app.asar')
      const exe = monta(posix.dirname(bin))
      assert.ok(existsSync(exe))
      instalarLancador(bin, exe, join('/p', 'src', 'cli', 'main.ts'), 'linux')
      assert.equal(conferir(bin, '/usr/bin/node'), 'desatualizado')
    }
    it(
      'outro executável',
      recusa(raiz => arquivo(raiz, 'Orca', 'orca-sidecar')),
    )
    it(
      'o CLI do Orca, de mesmo nome, em resources/bin',
      recusa(raiz => arquivo(raiz, 'Orca', 'resources', 'bin', 'orca-ide')),
    )
    it(
      'o atalho do CLI do Orca, de mesmo nome, fora da instalação',
      recusa(raiz => arquivo(raiz, 'linux-orca-cli-shim', 'orca-ide')),
    )
    it(
      'um diretório',
      recusa(raiz => raiz),
    )
    it(
      'um diretório com o nome do Electron',
      recusa(raiz => {
        const d = posix.join(raiz, 'Orca', 'orca-ide')
        mkdirSync(d, { recursive: true })
        return d
      }),
    )
  })
  describe('pacote que usa o Electron do sistema', () => {
    const runtime = '/usr/lib/stably-orca/runtime/bun-aot/orca-runtime'
    const electron = '/usr/lib/electron45/electron'
    const existe = (c: string) => [electron, '/usr/lib/electron45/resources/default_app.asar'].includes(c)
    const args = (bin: string, pai: string | null) => argsLancador(bin, '/p', runtime, 'linux', existe, () => pai)

    it('chama o Electron que abriu o orca-runtime e confere igual em qualquer processo', () => {
      const bin = novo()
      assert.equal(args(bin, electron)[1], electron)
      instalarLancador(...args(bin, electron))
      for (const p of [runtime, electron, '/usr/bin/node'])
        assert.equal(estadoLancador(lancadorEsperado(bin, '/p', p, 'linux', existe, () => electron)), 'ok', p)
    })
    it('lançador da 1.0.23, com o node do PATH, fica desatualizado', () => {
      const bin = novo()
      instalarLancador(...args(bin, null))
      assert.equal(estadoLancador(lancadorEsperado(bin, '/p', runtime, 'linux', existe, () => electron)), 'desatualizado')
    })
    it('Electron trocado por atualização com o Orca aberto: usa o novo, no mesmo caminho', () => {
      assert.equal(args('bin', `${electron} (deleted)`)[1], electron)
    })
    it('pai que não é Electron, sumiu ou não pôde ser lido: node do PATH', () => {
      for (const pai of ['/usr/bin/bash', '/usr/lib/electron44/electron', '/usr/lib/electron44/electron (deleted)', null])
        assert.equal(args('bin', pai)[1], null)
    })
  })
  it('orca-runtime ignora diretório com o nome do Electron', () => {
    const { bin, runtime, electron } = instalacao(false)
    mkdirSync(electron)
    assert.equal(argsLancador(bin, '/p', runtime, 'linux')[1], null)
  })
  it('Windows: node confere o .cmd com o separador nativo e sem diferenciar maiúsculas', () => {
    const conferirWin = (exe: string) => {
      const bin = novo()
      instalarLancador(bin, exe, join('C:\\p', 'src', 'cli', 'main.ts'), 'win32')
      const existe = (c: string) => c === exe || c === 'C:\\Orca\\resources\\app.asar'
      return estadoLancador(lancadorEsperado(bin, 'C:\\p', 'C:\\nodejs\\node.exe', 'win32', existe))
    }
    assert.equal(conferirWin('C:\\Orca\\Orca.exe'), 'ok')
    assert.equal(conferirWin('C:\\Orca\\orca.EXE'), 'ok')
    assert.equal(conferirWin('C:\\Orca\\outro.exe'), 'desatualizado')
    assert.equal(conferirWin('C:\\atalho\\Orca.exe'), 'desatualizado')
  })
  it('Windows: o .cmd segue a mesma regra', () => {
    const runtime = 'C:\\Orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
    const cmd = (existe: (c: string) => boolean) =>
      arquivosLancador(...argsLancador('bin', 'C:\\p', runtime, 'win32', existe))[join('bin', 'agent-pool.cmd')]
    assert.match(
      cmd(c => c === 'C:\\Orca\\Orca.exe'),
      /\r\n"C:\\Orca\\Orca\.exe" "[^"]+main\.ts" %\*\r\n/,
    )
    assert.match(
      cmd(() => false),
      /\r\nnode "[^"]+main\.ts" %\*\r\n/,
    )
  })
})

describe('arquivosLancador', () => {
  it('recusa caminho com $, crase ou % (expandem dentro das aspas)', () => {
    for (const ruim of ['C:/Users/R$tec/Orca.exe', 'C:/a`b/Orca.exe', 'C:/%TEMP%/Orca.exe']) {
      assert.throws(() => arquivosLancador('bin', ruim, 'C:/p/main.ts', 'linux'), /caminho inválido/)
    }
  })
})
