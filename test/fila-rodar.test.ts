import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { gravarAtomico } from '../src/core/atomico.ts'
import { HISTORICO_MAX_BYTES } from '../src/core/fila/historico.ts'
import { orfaoVivo } from '../src/core/fila/orfao.ts'
import { chaveFila, nomeProjeto } from '../src/core/fila/recurso.ts'
import { type EventoFila, rodarNaFila } from '../src/core/fila/rodar.ts'
import { listarTestes, soltarVaga } from '../src/core/fila/travas.ts'
import { paths } from '../src/core/paths.ts'
import type { ConfigFila } from '../src/core/tipos.ts'
import { type InfoTrava, publicar, retirar } from '../src/core/trava.ts'
import { arquivos, pidMorto, tmp } from './fila-util.ts'
import { envCasa } from './helpers/casa.ts'

const cfg = (o: Partial<ConfigFila> = {}): ConfigFila => ({
  modo: 'banco',
  vagas: 2,
  vagasPorProjeto: 1,
  teto: 3,
  processos: 8,
  esperaMaxS: 300,
  ...o,
})
const sai = (n: number) => [process.execPath, '-e', `process.exit(${n})`]

/** Relógio falso: dormir avança o tempo e chama `ao` (para espiar o estado durante a espera). */
function relogio(ao?: () => void) {
  let t = 1_000_000
  return {
    agora: () => t,
    dormir: async (ms: number) => {
      t += ms
      ao?.()
    },
  }
}

function ocupar(raiz: string, chave: string, vaga: number, pid: number, extra: Partial<InfoTrava> = {}) {
  const info: InfoTrava = { pid, inicio: 1, recurso: 'geral', worktree: '/w', projeto: 'p', comando: 'x', fila: chave, ...extra }
  assert.ok(publicar(join(raiz, chave, String(vaga)), info))
}

test('devolve o código do teste e libera vaga, teto e espera', async () => {
  const p = paths(tmp())
  assert.equal(await rodarNaFila({ dir: tmp(), comando: sai(7), config: cfg(), p, env: {} }), 7)
  assert.deepEqual(listarTestes(p), [])
  const vagas = (readdirSync(p.fila, { recursive: true }) as string[]).filter(f => /(^|[\\/])\d+$/.test(f))
  assert.deepEqual(vagas, [])
  assert.deepEqual(existsSync(p.espera) ? readdirSync(p.espera) : [], [])
})

test('comando inexistente sai 127 e libera tudo', async () => {
  const p = paths(tmp())
  assert.equal(await rodarNaFila({ dir: tmp(), comando: ['nao-existe-agent-pool-xyz'], config: cfg(), p, env: {} }), 127)
  assert.deepEqual(listarTestes(p), [])
})

test('roda gerenciador de pacotes (npm) sem shell do usuário', async () => {
  const p = paths(tmp())
  assert.equal(await rodarNaFila({ dir: tmp(), comando: ['npm', '--version'], config: cfg(), p, env: process.env }), 0)
})

test('sem comando e sem executor detectado sai 2', async () => {
  assert.equal(await rodarNaFila({ dir: tmp(), config: cfg(), p: paths(tmp()), env: {} }), 2)
})

test('global serializa recursos diferentes; banco não', async () => {
  const dirA = arquivos(tmp(), { '.env': 'DB_PORT=3306' })
  const dirB = arquivos(tmp(), { '.env': 'DB_PORT=3307' })
  const pg = paths(tmp())
  ocupar(pg.fila, chaveFila('global', 'x', 'x'), 1, process.pid)
  const r1 = relogio()
  assert.equal(
    await rodarNaFila({ dir: dirB, comando: sai(0), config: cfg({ modo: 'global', vagas: 1, esperaMaxS: 2 }), p: pg, env: {}, ...r1 }),
    75,
  )

  const pb = paths(tmp())
  ocupar(pb.fila, chaveFila('banco', 'mysql 127.0.0.1:3306', 'x'), 1, process.pid)
  const c = cfg({ modo: 'banco', vagas: 1, esperaMaxS: 2 })
  assert.equal(await rodarNaFila({ dir: dirB, comando: sai(0), config: c, p: pb, env: {}, ...relogio() }), 0)
  assert.equal(await rodarNaFila({ dir: dirA, comando: sai(0), config: c, p: pb, env: {}, ...relogio() }), 75)
})

test('projeto separa por projeto', async () => {
  const p = paths(tmp())
  const a = join(tmp(), 'proj-a')
  mkdirSync(a)
  const b = join(tmp(), 'proj-b')
  mkdirSync(b)
  ocupar(p.fila, chaveFila('projeto', 'geral', 'proj-a'), 1, process.pid)
  const c = cfg({ modo: 'projeto', vagasPorProjeto: 1, esperaMaxS: 2 })
  assert.equal(await rodarNaFila({ dir: b, comando: sai(0), config: c, p, env: {}, ...relogio() }), 0)
  assert.equal(await rodarNaFila({ dir: a, comando: sai(0), config: c, p, env: {}, ...relogio() }), 75)
})

test('teto vale nos três modos', async () => {
  for (const modo of ['global', 'banco', 'projeto'] as const) {
    const p = paths(tmp())
    ocupar(p.fila, '_teto', 1, process.pid)
    ocupar(p.fila, '_teto', 2, process.pid)
    const c = cfg({ modo, teto: 2, esperaMaxS: 2 })
    assert.equal(await rodarNaFila({ dir: tmp(), comando: sai(0), config: c, p, env: {}, ...relogio() }), 75, modo)
    assert.equal(existsSync(join(p.fila, 'geral', '1')), false, 'vaga da fila liberada ao estourar no teto')
  }
})

test('espera esgotada sai 75, mostra aguardando com desde_ts e apaga o registro', async () => {
  const p = paths(tmp())
  const chave = chaveFila('banco', 'geral', 'x')
  ocupar(p.fila, chave, 1, process.pid)
  const vistos: ReturnType<typeof listarTestes>[] = []
  const r = relogio(() => vistos.push(listarTestes(p)))
  const code = await rodarNaFila({ dir: tmp(), comando: sai(0), config: cfg({ vagas: 1, esperaMaxS: 3 }), p, env: {}, ...r })
  assert.equal(code, 75)
  const espera = vistos.flat().find(t => t.estado === 'aguardando')!
  assert.ok(espera, 'apareceu como aguardando')
  assert.equal(espera.pid, process.pid)
  assert.equal(typeof espera.desde_ts, 'number')
  assert.equal(espera.recurso, 'geral')
  assert.equal(readdirSync(p.espera).length, 0)
})

test('listarTestes: ordem execucao, aguardando, parado; do mais antigo', () => {
  const p = paths(tmp())
  const morto = pidMorto()
  ocupar(p.fila, 'geral', 1, process.pid, { inicio: 20 })
  ocupar(p.fila, 'geral', 2, process.pid, { inicio: 10 })
  ocupar(p.fila, 'outra', 1, morto, { inicio: 5 })
  for (const [pid, ts] of [
    [process.pid + 1, 7],
    [process.pid + 2, 3],
  ] as const) {
    mkdirSync(join(p.espera, String(pid)), { recursive: true })
    writeFileSync(
      join(p.espera, String(pid), 'info.json'),
      JSON.stringify({ pid, inicio: ts, recurso: 'geral', worktree: '/w', projeto: 'p', comando: 'x', fila: 'geral' }),
    )
  }
  const vivo = (pid: number) => pid !== morto
  const l = listarTestes(p, vivo)
  assert.deepEqual(
    l.map(t => [t.estado, t.desde_ts]),
    [
      ['execucao', 10],
      ['execucao', 20],
      ['aguardando', 3],
      ['aguardando', 7],
      ['parado', 5],
    ],
  )
  assert.equal(l[0].vaga, 2)
})

test('pid morto: trava vira parado e o próximo rodarNaFila recupera a vaga', async () => {
  const p = paths(tmp())
  const morto = pidMorto()
  ocupar(p.fila, chaveFila('banco', 'geral', 'x'), 1, morto)
  assert.equal(listarTestes(p)[0].estado, 'parado')
  const code = await rodarNaFila({ dir: tmp(), comando: sai(0), config: cfg({ vagas: 1, esperaMaxS: 2 }), p, env: {}, ...relogio() })
  assert.equal(code, 0)
  assert.deepEqual(listarTestes(p), [])
})

test('dois rodarNaFila concorrentes com 1 vaga nunca rodam juntos', async () => {
  const home = tmp()
  const log = join(tmp(), 'log.txt')
  writeFileSync(log, '')
  const filho = join(import.meta.dirname, 'fila-filho.ts')
  const sobe = () =>
    new Promise<number>((res, rej) => {
      const c = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', filho, home, tmp(), log], {
        stdio: 'inherit',
        env: envCasa(home),
      })
      c.on('error', rej)
      c.on('close', code => res(code ?? -1))
    })
  assert.deepEqual(await Promise.all([sobe(), sobe()]), [0, 0])
  assert.equal(readFileSync(log, 'utf8'), 'in\nout\nin\nout\n')
})

test('listarTestes: teste que segura a vaga e espera o teto aparece uma vez, como aguardando', () => {
  const p = paths(tmp())
  ocupar(p.fila, 'fila-x-3307', 1, process.pid, { inicio: 10 })
  mkdirSync(join(p.espera, String(process.pid)), { recursive: true })
  writeFileSync(
    join(p.espera, String(process.pid), 'info.json'),
    JSON.stringify({ pid: process.pid, inicio: 12, recurso: '3307', worktree: '/w', projeto: 'p', comando: 'x', fila: '_teto' }),
  )
  const l = listarTestes(p)
  assert.deepEqual(
    l.map(t => [t.pid, t.estado]),
    [[process.pid, 'aguardando']],
  )
})

test('modo banco: 1 vaga por banco mesmo com fila.vagas 2; outro banco roda', async () => {
  const a = arquivos(tmp(), { '.env': 'DB_PORT=3306\nDB_DATABASE=app_testing' })
  const b = arquivos(tmp(), { '.env': 'DB_PORT=3306\nDB_DATABASE=outro' })
  const p = paths(tmp())
  ocupar(p.fila, chaveFila('banco', 'mysql 127.0.0.1:3306/app_testing', 'x'), 1, process.pid)
  const c = cfg({ modo: 'banco', vagas: 2, esperaMaxS: 2 })
  assert.equal(await rodarNaFila({ dir: a, comando: sai(0), config: c, p, env: {}, ...relogio() }), 75)
  assert.equal(await rodarNaFila({ dir: b, comando: sai(0), config: c, p, env: {}, ...relogio() }), 0)
})

test('modo banco: recurso geral segue fila.vagas (2), só banco tem 1 vaga', async () => {
  const d = arquivos(tmp(), {})
  const p = paths(tmp())
  ocupar(p.fila, chaveFila('banco', 'geral', 'x'), 1, process.pid)
  assert.equal(await rodarNaFila({ dir: d, comando: sai(0), config: cfg({ vagas: 2, esperaMaxS: 2 }), p, env: {}, ...relogio() }), 0)
})

test('VAR=valor de banco na frente do comando define a fila (modo banco)', async () => {
  const d = arquivos(tmp(), { '.env': 'DB_PORT=3306\nDB_DATABASE=a' })
  const p = paths(tmp())
  ocupar(p.fila, chaveFila('banco', 'mysql 127.0.0.1:3306/b', 'x'), 1, process.pid)
  const comando = ['DB_DATABASE=b', process.execPath, '-e', '0']
  assert.equal(await rodarNaFila({ dir: d, comando, config: cfg({ esperaMaxS: 1 }), p, env: {}, ...relogio() }), 75)
})

test('VAR=valor na frente do comando vai para o env do filho', async () => {
  const p = paths(tmp())
  const comando = ['X=7', process.execPath, '-e', "process.exit(process.env.X === '7' ? 0 : 3)"]
  assert.equal(await rodarNaFila({ dir: tmp(), comando, config: cfg(), p, env: {} }), 0)
})

const FILHO = { pid: 4242, inicio: 1_000 }

test('listarTestes: dono morto com filho órfão vivo segue em execucao', () => {
  const p = paths(tmp())
  ocupar(p.fila, 'geral', 1, pidMorto(), { filho: FILHO })
  assert.equal(
    listarTestes(
      p,
      () => false,
      () => true,
    )[0].estado,
    'execucao',
  )
  assert.equal(
    listarTestes(
      p,
      () => false,
      () => false,
    )[0].estado,
    'parado',
  )
})

test('listarTestes: dono morto sem filho é parado sem consultar o órfão', () => {
  const p = paths(tmp())
  ocupar(p.fila, 'geral', 1, pidMorto())
  const orfao = () => assert.fail('não deveria consultar')
  assert.equal(listarTestes(p, () => false, orfao)[0].estado, 'parado')
})

test('rodarNaFila: vaga de dono morto com órfão vivo não é recuperada (sai 75)', async () => {
  const p = paths(tmp())
  const morto = pidMorto()
  const dir = join(p.fila, chaveFila('banco', 'geral', 'x'), '1')
  ocupar(p.fila, chaveFila('banco', 'geral', 'x'), 1, morto, { filho: FILHO })
  const code = await rodarNaFila({
    dir: tmp(),
    comando: sai(0),
    config: cfg({ vagas: 1, esperaMaxS: 2 }),
    p,
    env: {},
    orfao: () => true,
    ...relogio(),
  })
  assert.equal(code, 75)
  assert.equal(JSON.parse(readFileSync(join(dir, 'info.json'), 'utf8')).pid, morto)
})

test('rodarNaFila: vaga de dono morto com órfão morto é recuperada', async () => {
  const p = paths(tmp())
  ocupar(p.fila, chaveFila('banco', 'geral', 'x'), 1, pidMorto(), { filho: FILHO })
  const code = await rodarNaFila({
    dir: tmp(),
    comando: sai(0),
    config: cfg({ vagas: 1, esperaMaxS: 2 }),
    p,
    env: {},
    orfao: () => false,
    ...relogio(),
  })
  assert.equal(code, 0)
})

test('rodarNaFila anota o filho (pid e hora) na vaga da fila e na do teto', async () => {
  const p = paths(tmp())
  const saida = join(tmp(), 'filhos.json')
  // O filho relê até as duas travas trazerem o filho: a anotação do pai vem logo depois do spawn.
  const script = `const fs=require('fs'),path=require('path');let r=[];
const ach=(d)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const c=path.join(d,e.name);
if(e.isDirectory()&&!e.name.startsWith('.'))ach(c);else if(e.name==='info.json')r.push([path.basename(d),path.basename(path.dirname(d)),JSON.parse(fs.readFileSync(c,'utf8')).filho])}};
const fim=Date.now()+5000;
do{r=[];try{ach(process.argv[1])}catch{}if(r.length===2&&r.every((x)=>x[2]))break;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20)}while(Date.now()<fim);
fs.writeFileSync(process.argv[2],JSON.stringify(r))`
  const code = await rodarNaFila({
    dir: tmp(),
    comando: [process.execPath, '-e', script, p.fila, saida],
    config: cfg(),
    p,
    env: {},
    agora: () => 5_000,
  })
  assert.equal(code, 0)
  const r = JSON.parse(readFileSync(saida, 'utf8')) as [string, string, { pid: number; inicio: number } | undefined][]
  assert.equal(r.length, 2)
  assert.deepEqual(r.map(x => x[1]).sort(), ['_teto', chaveFila('banco', 'geral', 'x')].sort())
  for (const [, , filho] of r) {
    assert.ok(Number.isInteger(filho?.pid) && filho!.pid > 0)
    assert.equal(filho!.inicio, 5_000)
  }
})

test('orfaoVivo: pid inválido é falso', async () => {
  assert.equal(await orfaoVivo({ pid: -1, inicio: Date.now() }), false)
  assert.equal(await orfaoVivo({ pid: 1.5, inicio: Date.now() }), false)
  assert.equal(await orfaoVivo({ pid: 10, inicio: Number.NaN }), false)
})

test('orfaoVivo: lançador morto com processo lançado por ele vivo (Windows)', { skip: process.platform !== 'win32' }, async () => {
  const inicio = Date.now()
  const a = spawnSync(
    process.execPath,
    [
      '-e',
      `const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],{detached:true,stdio:'ignore'});c.unref();process.stdout.write(String(c.pid))`,
    ],
    { encoding: 'utf8' },
  )
  const b = Number(a.stdout)
  try {
    assert.ok(b > 0)
    const pai = a.pid
    assert.equal(await orfaoVivo({ pid: pai, inicio }), true)
    assert.equal(await orfaoVivo({ pid: pai, inicio: inicio + 120_000 }), false)
  } finally {
    try {
      process.kill(b)
    } catch {
      /* já saiu */
    }
  }
})

test('orfaoVivo: morto com a janela fechada fica guardado sem prazo (Windows)', { skip: process.platform !== 'win32' }, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = { pid: pidMorto(), inicio: Date.now() - 120_000 }
  assert.equal(await orfaoVivo(f), false)
  t.mock.timers.tick(60_000)
  const antes = performance.now()
  assert.equal(await orfaoVivo(f), false)
  assert.ok(performance.now() - antes < 100, 'a segunda leitura não roda o PowerShell')
})

test('listarTestes: a fila real da trava e do registro de espera vai na linha; ausente vira null', () => {
  const p = paths(tmp())
  ocupar(p.fila, 'proj-x', 1, process.pid, { inicio: 1 })
  mkdirSync(join(p.espera, String(process.pid + 1)), { recursive: true })
  writeFileSync(
    join(p.espera, String(process.pid + 1), 'info.json'),
    JSON.stringify({ pid: process.pid + 1, inicio: 2, recurso: 'geral', fila: '_teto' }),
  )
  mkdirSync(join(p.espera, String(process.pid + 2)), { recursive: true })
  writeFileSync(join(p.espera, String(process.pid + 2), 'info.json'), JSON.stringify({ pid: process.pid + 2, inicio: 3, recurso: 'geral' }))
  assert.deepEqual(
    listarTestes(p, () => true).map(t => t.fila),
    ['proj-x', '_teto', null],
  )
})

test('quem espera enxerga o teto novo da config: teto 1 → 2 durante a espera libera a vaga', async () => {
  const p = paths(tmp())
  ocupar(p.fila, '_teto', 1, process.pid)
  let atual = cfg({ modo: 'global', teto: 1, esperaMaxS: 30 })
  const r = relogio(() => {
    atual = cfg({ modo: 'global', teto: 2, esperaMaxS: 30 })
  })
  const code = await rodarNaFila({ dir: tmp(), comando: sai(0), config: atual, p, env: {}, lerConfig: () => atual, ...r })
  assert.equal(code, 0)
})

test('config ilegível durante a espera mantém os últimos valores', async () => {
  const p = paths(tmp())
  ocupar(p.fila, '_teto', 1, process.pid)
  const r = relogio()
  const code = await rodarNaFila({
    dir: tmp(),
    comando: sai(0),
    config: cfg({ modo: 'global', teto: 1, esperaMaxS: 2 }),
    p,
    env: {},
    lerConfig: () => {
      throw new Error('ilegível')
    },
    ...r,
  })
  assert.equal(code, 75)
})

test('VAR=x à frente vira env do teste; atribuição sozinha segue sendo o comando', async () => {
  const p = paths(tmp())
  const confere = ['AP_X=1', process.execPath, '-e', "process.exit(process.env.AP_X === '1' ? 0 : 9)"]
  assert.equal(await rodarNaFila({ dir: tmp(), comando: confere, config: cfg(), p, env: {} }), 0)
  assert.equal(await rodarNaFila({ dir: tmp(), comando: ['AP_X=1'], config: cfg(), p, env: {} }), 127)
})

test('Ctrl+C durante o aquecimento dos órfãos não deixa a volta tomar a vaga', async () => {
  const p = paths(tmp())
  const marca = join(tmp(), 'rodou')
  let chamadas = 0
  const codigo = await rodarNaFila({
    dir: tmp(),
    comando: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marca)}, 'x')`],
    config: cfg(),
    p,
    env: {},
    // 1ª chamada: limpeza inicial; 2ª: espera da fila; 3ª: espera do teto, a última antes de lançar,
    // com o sinal chegando enquanto consulta (a fila já foi tomada, então só o teto pode barrar o lançamento).
    aquecer: async () => {
      if (++chamadas === 3) process.emit('SIGINT', 'SIGINT')
    },
  })
  assert.equal(codigo, 130)
  assert.equal(existsSync(marca), false)
  assert.deepEqual(listarTestes(p), [])
})

test('sem orfao injetado, o aquecimento real recupera a vaga de dono e filho mortos (Windows)', {
  skip: process.platform !== 'win32',
}, async () => {
  const p = paths(tmp())
  const dir = tmp()
  const chave = chaveFila('banco', 'geral', nomeProjeto(dir))
  ocupar(p.fila, chave, 1, pidMorto(), { filho: { pid: pidMorto(), inicio: Date.now() - 120_000 } })
  const r = relogio()
  assert.equal(await rodarNaFila({ dir, comando: sai(0), config: cfg({ vagas: 1, esperaMaxS: 2 }), p, env: {}, ...r }), 0)
})

/** Lê `saida` das travas da vaga 1 de cada fila (a do teste e o teto) enquanto o filho roda. */
function espiarSaida(p: ReturnType<typeof paths>, vistos: { fila: string; saida: { linha: string; linhas: number; ts: number } }[]) {
  return setInterval(() => {
    if (!existsSync(p.fila)) return
    for (const fila of readdirSync(p.fila)) {
      try {
        const i = JSON.parse(readFileSync(join(p.fila, fila, '1', 'info.json'), 'utf8'))
        if (i.saida) vistos.push({ fila, saida: i.saida })
      } catch {
        // trava ainda não publicada ou em troca
      }
    }
  }, 20)
}

test('a saída do filho chega ao stdout do pai e o código é o do filho', async () => {
  const p = paths(tmp())
  const cmd = [process.execPath, '-e', "console.log('  3 / 10 ( 30%)'); setTimeout(() => process.exit(4), 50)"]
  const escritos: Buffer[] = []
  const original = process.stdout.write
  process.stdout.write = ((c: Buffer | string) => {
    escritos.push(Buffer.from(c))
    return true
  }) as typeof process.stdout.write
  let code: number
  try {
    code = await rodarNaFila({ dir: tmp(), comando: cmd, config: cfg(), p, env: {} })
  } finally {
    process.stdout.write = original
  }
  assert.equal(code, 4)
  assert.match(Buffer.concat(escritos).toString(), /3 \/ 10 \( 30%\)/)
})

test('a trava da fila e a do teto recebem saida; no máximo uma gravação por segundo', async () => {
  const p = paths(tmp())
  const vistos: { fila: string; saida: { linha: string; linhas: number; ts: number } }[] = []
  const espia = espiarSaida(p, vistos)
  const cmd = [process.execPath, '-e', "console.log('a'); setTimeout(() => { console.log('b'); setTimeout(() => {}, 500) }, 300)"]
  try {
    await rodarNaFila({ dir: tmp(), comando: cmd, config: cfg(), p, env: {} })
  } finally {
    clearInterval(espia)
  }
  assert.ok(new Set(vistos.map(v => v.fila)).has('_teto'))
  assert.ok(new Set(vistos.map(v => v.fila)).size >= 2)
  assert.deepEqual([vistos[0].saida.linha, vistos[0].saida.linhas, typeof vistos[0].saida.ts], ['a', 1, 'number'])
  // 'b' chega 300 ms depois, dentro da janela de 1 s: não é gravada
  assert.ok(vistos.every(v => v.saida.linhas === 1))
})

test('leitor que fecha o pipe cedo (| head) não derruba a fila: sai com o código do teste e solta as vagas', async () => {
  const home = tmp()
  const filho = spawn(process.execPath, ['--experimental-strip-types', join(import.meta.dirname, 'fila-pipe-fechado.ts'), home, tmp()], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let err = ''
  filho.stderr.on('data', d => {
    err += d
  })
  await new Promise<void>(r => filho.stdout.once('data', () => r()))
  filho.stdout.destroy()
  const code = await new Promise<number | null>(r => filho.on('close', r))
  assert.equal(code, 3, err)
  assert.doesNotMatch(err, /Unhandled 'error' event|EPIPE/)
  const vagas = (existsSync(paths(home).fila) ? (readdirSync(paths(home).fila, { recursive: true }) as string[]) : []).filter(f =>
    /(^|[/])\d+$/.test(f),
  )
  assert.deepEqual(vagas, [])
})

test('neto que herda a saída e segue vivo não prende a fila: devolve o código do teste e solta as vagas', async () => {
  const p = paths(tmp())
  const pidArq = join(tmp(), 'neto.pid')
  const script = `const {spawn}=require('child_process');const n=spawn(process.execPath,['-e','setTimeout(()=>{},5000)'],{detached:true,stdio:'inherit'});require('fs').writeFileSync(${JSON.stringify(pidArq)},String(n.pid));n.unref()`
  const t0 = Date.now()
  try {
    assert.equal(await rodarNaFila({ dir: tmp(), comando: [process.execPath, '-e', script], config: cfg(), p, env: {} }), 0)
    assert.ok(Date.now() - t0 < 2000, `demorou ${Date.now() - t0} ms`)
    assert.deepEqual(listarTestes(p), [])
  } finally {
    try {
      process.kill(Number(readFileSync(pidArq, 'utf8')))
    } catch {
      // neto já saiu
    }
  }
})

test('a gravação pendente da saída chega à trava com o filho vivo e calado', async () => {
  const p = paths(tmp())
  const vistos: { fila: string; saida: { linha: string; linhas: number; ts: number } }[] = []
  const espia = espiarSaida(p, vistos)
  const cmd = [process.execPath, '-e', "console.log('a'); setTimeout(() => console.log('b'), 300); setTimeout(() => {}, 1800)"]
  try {
    await rodarNaFila({ dir: tmp(), comando: cmd, config: cfg(), p, env: {} })
  } finally {
    clearInterval(espia)
  }
  assert.ok(
    vistos.some(v => v.saida.linhas === 2 && v.saida.linha === 'b'),
    JSON.stringify(vistos.map(v => v.saida.linhas)),
  )
})

test('compacto: a trava recebe a última linha com os pontos das linhas completas e da linha em andamento', async () => {
  const p = paths(tmp())
  const vistos: { fila: string; saida: { linha: string; linhas: number; ts: number } }[] = []
  const espia = espiarSaida(p, vistos)
  const script =
    "process.stdout.write('Running\\n  ' + '.'.repeat(120) + '\\n'); setTimeout(() => process.stdout.write('  ' + '.'.repeat(37)), 200); setTimeout(() => {}, 1600)"
  try {
    await rodarNaFila({ dir: tmp(), comando: [process.execPath, '-e', script], config: cfg(), p, env: {} })
  } finally {
    clearInterval(espia)
  }
  assert.ok(
    vistos.some(v => v.saida.linha === '.'.repeat(157)),
    JSON.stringify(vistos.map(v => v.saida.linha?.length)),
  )
})

test('terminal lento (contrapressão): a folga do exit espera o drain e o resumo final chega', async () => {
  const p = paths(tmp())
  const script = "let i=0;const t=setInterval(()=>{console.log('linha '+i);if(++i===10){clearInterval(t);console.log('RESUMO FINAL')}},10)"
  const chunks: Buffer[] = []
  const original = process.stdout.write
  let travado = true
  process.stdout.write = ((c: Buffer | string, ...resto: never[]) => {
    // Só a saída do filho é retida; os eventos do reporter do node:test seguem para o stdout real.
    if (!/^((linha \d|RESUMO FINAL)\r?\n)+$/.test(Buffer.from(c).toString())) return original.call(process.stdout, c, ...resto)
    chunks.push(Buffer.from(c))
    return !travado
  }) as typeof process.stdout.write
  // O drain só vem bem depois do exit + 500 ms da folga.
  const drenar = setTimeout(() => {
    travado = false
    process.stdout.emit('drain')
  }, 2000)
  let code: number
  try {
    code = await rodarNaFila({ dir: tmp(), comando: [process.execPath, '-e', script], config: cfg(), p, env: {} })
  } finally {
    clearTimeout(drenar)
    process.stdout.write = original
  }
  const saida = Buffer.concat(chunks).toString()
  assert.equal(code, 0)
  assert.match(saida, /^RESUMO FINAL\r?$/m)
  assert.equal(saida.match(/linha \d\r?$/gm)?.length, 10)
})

const scriptListagem = (corpo: string) => [process.execPath, '-e', corpo]
const plano = (corpo: string) => () => scriptListagem(corpo)
const calado = [process.execPath, '-e', "console.log('x'); setTimeout(() => {}, 1500)"]

test('listagem em paralelo grava o total na saida das duas travas', async () => {
  const p = paths(tmp())
  const vistos: { fila: string; saida: { total: number | null; ts: number } }[] = []
  const espia = espiarSaida(p, vistos as never)
  const lista = "console.log('Available tests:'); for (const n of ['a', 'b', 'c']) console.log(' - T\\X::' + n)"
  try {
    await rodarNaFila({ dir: tmp(), comando: calado, config: cfg(), p, env: {}, listagem: plano(lista) })
  } finally {
    clearInterval(espia)
  }
  const comTotal = vistos.filter(v => v.saida.total === 3)
  assert.ok(comTotal.length > 0, JSON.stringify(vistos))
  assert.ok(new Set(comTotal.map(v => v.fila)).size >= 2, 'as duas travas')
})

test('listagem que falha, sai com erro ou não lista nada não grava total', async () => {
  for (const corpo of ["console.log('Available tests:'); process.exit(1)", "console.log('Available tests:')", 'process.exit(0)']) {
    const p = paths(tmp())
    const vistos: { fila: string; saida: { total: number | null } }[] = []
    const espia = espiarSaida(p, vistos as never)
    try {
      await rodarNaFila({ dir: tmp(), comando: calado, config: cfg(), p, env: {}, listagem: plano(corpo) })
    } finally {
      clearInterval(espia)
    }
    assert.ok(vistos.length > 0 && vistos.every(v => v.saida.total === null), corpo)
  }
})

test('listagem ainda rodando é morta quando o teste termina', async () => {
  const p = paths(tmp())
  const pidArq = join(tmp(), 'listagem.pid')
  const corpo = `require('fs').writeFileSync(${JSON.stringify(pidArq)}, String(process.pid)); setTimeout(() => {}, 30000)`
  assert.equal(await rodarNaFila({ dir: tmp(), comando: calado, config: cfg(), p, env: {}, listagem: plano(corpo) }), 0)
  const pid = Number(readFileSync(pidArq, 'utf8'))
  let vivo = true
  for (let i = 0; i < 30 && vivo; i++) {
    try {
      process.kill(pid, 0)
      await new Promise(r => setTimeout(r, 100))
    } catch {
      vivo = false
    }
  }
  assert.equal(vivo, false, 'listagem deixada viva')
})

test('a saída da listagem nunca vai ao stdout do pai', async () => {
  const p = paths(tmp())
  const escritos: string[] = []
  const original = process.stdout.write
  process.stdout.write = ((c: Buffer | string, ...resto: never[]) => {
    escritos.push(Buffer.from(c).toString())
    return original.call(process.stdout, c, ...resto)
  }) as typeof process.stdout.write
  try {
    await rodarNaFila({
      dir: tmp(),
      comando: calado,
      config: cfg(),
      p,
      env: {},
      listagem: plano(
        "console.log('Available tests:'); console.log(' - SEGREDO_DA_LISTAGEM::a'); console.error('SEGREDO_DA_LISTAGEM_ERR')",
      ),
    })
  } finally {
    process.stdout.write = original
  }
  assert.ok(escritos.some(e => e.includes('x')))
  assert.ok(!escritos.some(e => e.includes('SEGREDO_DA_LISTAGEM')))
})

const historico = (p: ReturnType<typeof paths>, nome = 'historico.jsonl') => readFileSync(join(p.state, nome), 'utf8')

test('cada teste terminado registra espera e execução, sem a linha de comando', async () => {
  const p = paths(tmp())
  const dir = tmp()
  const chave = chaveFila('banco', 'geral', 'x')
  ocupar(p.fila, chave, 1, process.pid)
  let t = 1_000_000
  let voltas = 0
  const eventos: EventoFila[] = []
  const rodar = () =>
    rodarNaFila({
      dir,
      comando: [...sai(3), 'SEGREDO'],
      config: cfg({ vagas: 1, esperaMaxS: 2 }),
      p,
      env: {},
      agora: () => t,
      dormir: async ms => {
        t += ms
        if (++voltas === 4) soltarVaga(join(p.fila, chave), 1)
      },
      // Chamada logo depois do lançamento: é o tempo de execução no relógio falso.
      listagem: () => {
        t += 3000
        return null
      },
      avisar: e => eventos.push(e),
    })

  assert.equal(await rodar(), 3)
  ocupar(p.fila, chave, 1, process.pid)
  assert.equal(await rodar(), 75)

  const linhas = historico(p)
    .trimEnd()
    .split('\n')
    .map(l => JSON.parse(l))
  const comum = { projeto: basename(dir), processos: 8, vagas: 1, teto: 3 }
  assert.deepEqual(linhas, [
    { inicio: new Date(1_000_000).toISOString(), esperaS: 1, execucaoS: 3, codigo: 3, ...comum },
    { inicio: new Date(1_004_000).toISOString(), esperaS: 2, execucaoS: 0, codigo: 75, ...comum },
  ])
  assert.doesNotMatch(historico(p), /SEGREDO|process\.exit/)
  assert.deepEqual(
    eventos.filter(e => e.codigo === 'tempos'),
    [
      { codigo: 'tempos', esperaS: 1, execucaoS: 3 },
      { codigo: 'tempos', esperaS: 2, execucaoS: 0 },
    ],
  )
})

test('histórico cheio vira historico.1.jsonl e o novo começa do zero', async () => {
  const p = paths(tmp())
  const velho = `${'x'.repeat(HISTORICO_MAX_BYTES)}\n`
  arquivos(p.state, { 'historico.jsonl': velho, 'historico.1.jsonl': 'descartado\n' })
  assert.equal(await rodarNaFila({ dir: tmp(), comando: sai(0), config: cfg(), p, env: {} }), 0)
  assert.equal(historico(p, 'historico.1.jsonl'), velho)
  assert.equal(JSON.parse(historico(p)).codigo, 0)
})

test('falha ao gravar o histórico não muda o código do teste', async () => {
  const p = paths(tmp())
  mkdirSync(join(p.state, 'historico.jsonl'), { recursive: true })
  assert.equal(await rodarNaFila({ dir: tmp(), comando: sai(7), config: cfg(), p, env: {} }), 7)
})

test('stderr fechado pelo leitor não troca o código de saída do teste', async () => {
  const main = join(import.meta.dirname, '..', 'src', 'cli', 'main.ts')
  const script = 'setTimeout(() => process.exit(3), 300)'
  const home = arquivos(tmp(), { 'orca-falso': '' })
  // Caminho real, achado antes de trocar o HOME: o `node` do PATH pode ser um wrapper que depende dele.
  const node = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim()
  const filho = spawn(
    process.execPath,
    // Neto `node`, não execPath: o CLI limpa ELECTRON_RUN_AS_NODE e, no `orca plugin test`, abriria o app.
    ['--experimental-strip-types', '--no-warnings', main, 'test', '--', node, '-e', script],
    {
      cwd: tmp(),
      // Sem bit de execução: nada chama o Orca instalado (um caminho ausente cairia nele).
      env: envCasa(home, { ...process.env, ORCA_CMD: join(home, 'orca-falso') }),
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  )
  filho.stderr.destroy()
  assert.equal(await new Promise(r => filho.on('close', r)), 3)
})

test('fila.ram_min: 0 não consulta a RAM; abaixo do mínimo espera e libera quando sobe', async () => {
  let leituras = 0
  const desligado = await rodarNaFila({
    dir: tmp(),
    comando: sai(0),
    config: cfg(),
    p: paths(tmp()),
    env: {},
    ramLivre: async () => {
      leituras++
      return 0
    },
    ...relogio(),
  })
  assert.equal([desligado, leituras].join(), '0,0')

  const r = relogio()
  const eventos: string[] = []
  const code = await rodarNaFila({
    dir: tmp(),
    comando: sai(0),
    config: cfg({ ramMinGb: 4 }),
    p: paths(tmp()),
    env: {},
    ramLivre: async () => (r.agora() < 1_005_000 ? 1.5 : 10),
    avisar: e => eventos.push(e.codigo === 'aguardando_ram' ? `ram ${e.livre}/${e.minimo}` : e.codigo),
    ...r,
  })
  assert.equal(code, 0)
  assert.deepEqual(eventos, ['aguardando', 'ram 1.5/4', 'tempos']) // um aviso só, mesmo com várias voltas
})

test('fila.ram_min: a leitura da RAM é reaproveitada por 2 s', async () => {
  const r = relogio()
  let leituras = 0
  await rodarNaFila({
    dir: tmp(),
    comando: sai(0),
    config: cfg({ ramMinGb: 4, esperaMaxS: 5 }),
    p: paths(tmp()),
    env: {},
    ramLivre: async () => {
      leituras++
      return 1
    },
    ...r,
  })
  assert.equal(leituras, 3) // 5 s de espera, uma leitura a cada 2 s
})

test('fila.ram_min: teste iniciado há menos de 60 s desconta o mínimo', async () => {
  const p = paths(tmp())
  const r = relogio()
  ocupar(p.fila, '_teto', 1, process.pid, { inicio: r.agora() - 10_000, filho: { pid: process.pid, inicio: r.agora() - 10_000 } })
  const c = cfg({ ramMinGb: 4, esperaMaxS: 2 })
  // 6 GB livres cobririam o mínimo, mas o teste recente já reserva 4: sobram 2 < 4.
  assert.equal(await rodarNaFila({ dir: tmp(), comando: sai(0), config: c, p, env: {}, ramLivre: async () => 6, ...r }), 75)
  // 8 GB: 8 - 4 >= 4.
  assert.equal(await rodarNaFila({ dir: tmp(), comando: sai(0), config: c, p, env: {}, ramLivre: async () => 8, ...relogio() }), 0)
})

test('fila.ram_min: teste iniciado há 60 s ou mais não desconta', async () => {
  const p = paths(tmp())
  const r = relogio()
  ocupar(p.fila, '_teto', 1, process.pid, { inicio: r.agora() - 70_000, filho: { pid: process.pid, inicio: r.agora() - 70_000 } })
  const c = cfg({ ramMinGb: 4, esperaMaxS: 2 })
  assert.equal(await rodarNaFila({ dir: tmp(), comando: sai(0), config: c, p, env: {}, ramLivre: async () => 6, ...r }), 0)
})

test('fila.ram_min: leitura inconclusiva (null) não bloqueia', async () => {
  const c = cfg({ ramMinGb: 4, esperaMaxS: 2 })
  assert.equal(
    await rodarNaFila({ dir: tmp(), comando: sai(0), config: c, p: paths(tmp()), env: {}, ramLivre: async () => null, ...relogio() }),
    0,
  )
})

test('fila.ram_min: RAM que não sobe estoura a espera com 75 e libera a vaga da fila', async () => {
  const p = paths(tmp())
  const eventos: string[] = []
  const code = await rodarNaFila({
    dir: tmp(),
    comando: sai(0),
    config: cfg({ ramMinGb: 4, esperaMaxS: 2 }),
    p,
    env: {},
    ramLivre: async () => 1,
    avisar: e => eventos.push(e.codigo === 'ocupada' ? `ocupada ${e.fila}` : e.codigo),
    ...relogio(),
  })
  assert.equal(code, 75)
  assert.deepEqual(eventos, ['aguardando', 'aguardando_ram', 'ocupada _teto', 'tempos'])
  assert.deepEqual(listarTestes(p), [])
})

test('fila.ram_min: com o teto cheio a RAM não é lida', async () => {
  const p = paths(tmp())
  ocupar(p.fila, '_teto', 1, process.pid, { inicio: 1, filho: { pid: process.pid, inicio: 1 } })
  let leituras = 0
  const code = await rodarNaFila({
    dir: tmp(),
    comando: sai(0),
    config: cfg({ teto: 1, ramMinGb: 4, esperaMaxS: 2 }),
    p,
    env: {},
    ramLivre: async () => {
      leituras++
      return 100
    },
    ...relogio(),
  })
  assert.equal([code, leituras].join(), '75,0')
})

const MODOS = ['global', 'banco', 'projeto'] as const
type Modo = (typeof MODOS)[number]

/** Modo com `n` vagas na fila dele. */
const noModo = (modo: Modo, n = 1, extra: Partial<ConfigFila> = {}) => cfg({ modo, vagas: n, vagasPorProjeto: n, esperaMaxS: 30, ...extra })

/** Projeto com banco próprio: nome, recurso e chave da fila em cada modo. */
function projetoTeste(nome = 'proj-a', banco = 'a_testing') {
  const dir = arquivos(join(tmp(), nome), { '.env': `DB_PORT=3306\nDB_DATABASE=${banco}` })
  const recurso = `mysql 127.0.0.1:3306/${banco}`
  return { dir, nome, recurso, chave: (modo: Modo) => chaveFila(modo, recurso, nome) }
}

/** Ocupa a vaga com um teste de outro dono vivo (o runner), de `projeto` e `recurso`. */
const outro = (p: ReturnType<typeof paths>, chave: string, projeto: string, recurso: string, vaga = 1, extra: Partial<InfoTrava> = {}) =>
  ocupar(p.fila, chave, vaga, process.ppid, { projeto, recurso, ...extra })

const vagasPresas = (p: ReturnType<typeof paths>) =>
  (existsSync(p.fila) ? (readdirSync(p.fila, { recursive: true }) as string[]) : [])
    .map(f => f.replaceAll('\\', '/'))
    .filter(f => /\/\d+$/.test(f))
    .sort()

const esperas = (p: ReturnType<typeof paths>) => (existsSync(p.espera) ? readdirSync(p.espera) : [])

const minhaEspera = (p: ReturnType<typeof paths>) =>
  JSON.parse(readFileSync(join(p.espera, String(process.pid), 'info.json'), 'utf8')) as InfoTrava

/** Roda com a config viva: `naVolta` roda a cada volta da espera e pode trocar a config lida. */
async function comConfigViva(
  p: ReturnType<typeof paths>,
  dir: string,
  inicial: ConfigFila,
  naVolta: (volta: number, mudar: (c: ConfigFila) => void) => void,
  extra: Partial<Parameters<typeof rodarNaFila>[0]> = {},
) {
  let atual = inicial
  let volta = 0
  const eventos: string[] = []
  const r = relogio(() =>
    naVolta(++volta, c => {
      atual = c
    }),
  )
  const code = await rodarNaFila({
    dir,
    comando: sai(0),
    config: inicial,
    lerConfig: () => atual,
    p,
    env: {},
    avisar: e => eventos.push(e.codigo === 'aguardando' || e.codigo === 'ocupada' ? `${e.codigo} ${e.fila}` : e.codigo),
    ...r,
    ...extra,
  })
  return { code, eventos }
}

const trocas = MODOS.flatMap(antes => MODOS.filter(d => d !== antes).map(depois => [antes, depois] as const))

test('quem espera a fila passa à fila do modo novo e entra quando há vaga nela (seis trocas)', async () => {
  for (const [antes, depois] of trocas) {
    const p = paths(tmp())
    const eu = projetoTeste()
    // Enche a fila de antes: em global, um teste alheio; em banco, do mesmo banco; em projeto, do mesmo projeto.
    const projeto = antes === 'projeto' ? eu.nome : 'outro'
    const recurso = antes === 'banco' ? eu.recurso : 'mysql 127.0.0.1:3306/outro'
    outro(p, eu.chave(antes), projeto, recurso)
    const r = await comConfigViva(p, eu.dir, noModo(antes), (v, mudar) => {
      if (v === 2) mudar(noModo(depois, 2))
    })
    assert.equal(r.code, 0, `${antes} → ${depois}`)
    assert.deepEqual(r.eventos, [`aguardando ${eu.chave(antes)}`, 'tempos'], `${antes} → ${depois}`)
    assert.deepEqual(vagasPresas(p), [`${eu.chave(antes)}/1`], `${antes} → ${depois}`)
    assert.deepEqual(esperas(p), [])
  }
})

test('fila nova cheia: um aviso por troca, um registro só, prazo contado do início e ocupada cita a fila atual (seis trocas)', async () => {
  for (const [antes, depois] of trocas) {
    const p = paths(tmp())
    const eu = projetoTeste()
    outro(p, eu.chave(antes), eu.nome, eu.recurso)
    const vistos: InfoTrava[] = []
    const r = await comConfigViva(p, eu.dir, noModo(antes, 1, { esperaMaxS: 3 }), (v, mudar) => {
      if (v === 4) mudar(noModo(depois, 1, { esperaMaxS: 3 }))
      vistos.push(minhaEspera(p))
      assert.equal(esperas(p).length, 1)
    })
    const caso = `${antes} → ${depois}`
    assert.equal(r.code, 75, caso)
    assert.deepEqual(
      r.eventos,
      [`aguardando ${eu.chave(antes)}`, `aguardando ${eu.chave(depois)}`, `ocupada ${eu.chave(depois)}`, 'tempos'],
      caso,
    )
    assert.equal(vistos.length, 12, caso)
    assert.equal(vistos.at(-1)!.fila, eu.chave(depois), caso)
    assert.equal(new Set(vistos.map(i => i.inicio)).size, 1, caso)
    assert.deepEqual(vagasPresas(p), [`${eu.chave(antes)}/1`], caso)
    assert.deepEqual(esperas(p), [])
  }
})

test('projeto 4 → global 1: com um rodando em outro projeto, o próximo espera; termina e ele entra', async () => {
  const eu = projetoTeste()
  const b = projetoTeste('proj-b', 'b_testing')
  const p = paths(tmp())
  outro(p, b.chave('projeto'), b.nome, b.recurso)
  outro(p, '_teto', 'x', 'geral')
  const r = await comConfigViva(p, eu.dir, noModo('projeto', 4, { teto: 1 }), (v, mudar) => {
    if (v === 2) mudar(noModo('global', 1, { teto: 1 }))
    if (v === 3) soltarVaga(join(p.fila, '_teto'), 1)
    if (v === 6) {
      assert.deepEqual(vagasPresas(p), [`${b.chave('projeto')}/1`])
      soltarVaga(join(p.fila, b.chave('projeto')), 1)
    }
  })
  assert.equal(r.code, 0)
  assert.deepEqual(r.eventos, ['aguardando _teto', 'aguardando global', 'tempos'])
})

test('projeto 1 → global 4: quem esperava entra', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  outro(p, eu.chave('projeto'), eu.nome, eu.recurso)
  const r = await comConfigViva(p, eu.dir, noModo('projeto'), (v, mudar) => {
    // Só o modo e as vagas globais mudam: a fila por projeto segue com 1 e cheia.
    if (v === 2) mudar(noModo('global', 4, { vagasPorProjeto: 1 }))
  })
  assert.equal(r.code, 0)
})

test('só a quantidade sobe (1 → 2) com um esperando a fila: ele entra', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  outro(p, 'global', 'x', 'geral')
  const r = await comConfigViva(p, eu.dir, noModo('global'), (v, mudar) => {
    if (v === 2) mudar(noModo('global', 2))
  })
  assert.equal(r.code, 0)
  assert.deepEqual(r.eventos, ['aguardando global', 'tempos'])
})

test('teste rodando em outra pasta conta na fila do modo vigente só quando é dela', async () => {
  const eu = projetoTeste()
  const geral = { dir: tmp(), nome: 'proj-g' }
  const casos: [string, Modo, number, string, [string, string, string][], number][] = [
    // nome, modo vigente, vagas, dir, ocupantes [pasta, projeto, recurso], código
    ['banco, mesmo banco rodando', 'banco', 1, eu.dir, [['global', 'x', eu.recurso]], 75],
    ['banco, outro banco', 'banco', 1, eu.dir, [['global', 'x', 'mysql 127.0.0.1:3306/x']], 0],
    ['projeto, mesmo projeto', 'projeto', 1, eu.dir, [['global', eu.nome, 'geral']], 75],
    ['projeto, outro projeto', 'projeto', 1, eu.dir, [['global', 'x', eu.recurso]], 0],
    ['global, qualquer um', 'global', 1, eu.dir, [['proj-x', 'x', 'geral']], 75],
    [
      'banco, fila geral cheia por dois de fora',
      'banco',
      2,
      geral.dir,
      [
        ['global', 'x', 'geral'],
        ['proj-y', 'y', 'geral'],
      ],
      75,
    ],
    ['banco, fila geral com um de fora e vaga sobrando', 'banco', 2, geral.dir, [['global', 'x', 'geral']], 0],
  ]
  for (const [nome, modo, n, dir, ocupantes, codigo] of casos) {
    const p = paths(tmp())
    for (const [pasta, projeto, recurso] of ocupantes) outro(p, pasta, projeto, recurso)
    const r = await comConfigViva(p, dir, noModo(modo, n, { esperaMaxS: 2 }), () => {})
    assert.equal(r.code, codigo, nome)
  }
})

test('trava de fora: sem recurso e projeto não é adivinhada; dono morto não conta, órfão vivo conta', async () => {
  const eu = projetoTeste()
  const roda = async (modo: Modo, ocupante: (p: ReturnType<typeof paths>) => void, orfao?: boolean) => {
    const p = paths(tmp())
    ocupante(p)
    const extra = orfao === undefined ? {} : { orfao: () => orfao }
    return (await comConfigViva(p, eu.dir, noModo(modo, 1, { esperaMaxS: 2 }), () => {}, extra)).code
  }
  const semCampos = (p: ReturnType<typeof paths>) => ocupar(p.fila, 'proj-z', 1, process.ppid, { recurso: null, projeto: null })
  assert.equal(await roda('banco', semCampos), 0)
  assert.equal(await roda('projeto', semCampos), 0)
  assert.equal(await roda('global', semCampos), 75, 'a chave global não depende de campo')

  const morto = (filho?: typeof FILHO) => (p: ReturnType<typeof paths>) => ocupar(p.fila, 'proj-z', 1, pidMorto(), { filho })
  assert.equal(await roda('global', morto()), 0)
  assert.equal(await roda('global', morto(FILHO), true), 75)
  assert.equal(await roda('global', morto(FILHO), false), 0)

  assert.equal(await roda('global', p => outro(p, '_teto', eu.nome, eu.recurso)), 0, 'o teto não gasta vaga de fila')
})

test('limite conta as vagas ocupadas acima dele e as de fora, não só as de 1 a n', async () => {
  const eu = projetoTeste()
  const roda = async (n: number, ocupantes: [string, number][]) => {
    const p = paths(tmp())
    for (const [pasta, vaga] of ocupantes) outro(p, pasta, 'x', 'geral', vaga)
    return (await comConfigViva(p, eu.dir, noModo('global', n, { esperaMaxS: 2 }), () => {})).code
  }
  assert.equal(await roda(1, [['global', 3]]), 75)
  assert.equal(
    await roda(2, [
      ['global', 3],
      ['proj-x', 1],
    ]),
    75,
  )
  assert.equal(
    await roda(3, [
      ['global', 3],
      ['proj-x', 1],
    ]),
    0,
  )
})

test('com a vaga e esperando o teto: a troca solta a antiga, pega a nova e não zera a espera (seis trocas)', async () => {
  for (const [antes, depois] of trocas) {
    const p = paths(tmp())
    const eu = projetoTeste()
    outro(p, '_teto', 'x', 'geral')
    const inicios = new Set<number>()
    const r = await comConfigViva(p, eu.dir, noModo(antes, 1, { teto: 1 }), (v, mudar) => {
      inicios.add(minhaEspera(p).inicio)
      if (v === 1) assert.deepEqual(vagasPresas(p), ['_teto/1', `${eu.chave(antes)}/1`].sort())
      if (v === 2) mudar(noModo(depois, 1, { teto: 1 }))
      if (v === 4) {
        assert.deepEqual(vagasPresas(p), ['_teto/1', `${eu.chave(depois)}/1`].sort(), `${antes} → ${depois}`)
        assert.equal(minhaEspera(p).fila, '_teto')
        soltarVaga(join(p.fila, '_teto'), 1)
      }
    })
    assert.equal(r.code, 0, `${antes} → ${depois}`)
    assert.deepEqual(r.eventos, ['aguardando _teto', 'tempos'], `${antes} → ${depois}`)
    assert.equal(inicios.size, 1, `${antes} → ${depois}`)
    assert.deepEqual(vagasPresas(p), [])
    assert.deepEqual(esperas(p), [])
  }
})

test('esperando o teto, troca para fila cheia: solta a antiga, espera a nova e volta ao teto', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  outro(p, '_teto', 'x', 'geral')
  const inicios = new Set<number>()
  const r = await comConfigViva(p, eu.dir, noModo('projeto', 1, { teto: 1 }), (v, mudar) => {
    inicios.add(minhaEspera(p).inicio)
    if (v === 2) {
      outro(p, 'global', 'y', 'geral')
      mudar(noModo('global', 1, { teto: 1 }))
    }
    if (v === 4) {
      assert.deepEqual(vagasPresas(p), ['_teto/1', 'global/1'])
      assert.equal(minhaEspera(p).fila, 'global')
      soltarVaga(join(p.fila, 'global'), 1)
    }
    if (v === 6) soltarVaga(join(p.fila, '_teto'), 1)
  })
  assert.equal(r.code, 0)
  assert.deepEqual(r.eventos, ['aguardando _teto', 'aguardando global', 'aguardando _teto', 'tempos'])
  assert.equal(inicios.size, 1)
  assert.deepEqual(vagasPresas(p), [])
})

test('duas trocas seguidas e volta ao modo inicial: a vaga acompanha e sobra uma só', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  outro(p, '_teto', 'x', 'geral')
  const passos: Modo[] = ['projeto', 'global', 'banco', 'projeto']
  const presas: string[][] = []
  const r = await comConfigViva(p, eu.dir, noModo('projeto', 1, { teto: 1 }), (v, mudar) => {
    presas.push(vagasPresas(p).filter(f => f !== '_teto/1'))
    if (v < passos.length) mudar(noModo(passos[v], 1, { teto: 1 }))
    else soltarVaga(join(p.fila, '_teto'), 1)
  })
  assert.equal(r.code, 0)
  assert.deepEqual(
    presas,
    passos.map(m => [`${eu.chave(m)}/1`]),
  )
})

test('só a quantidade cai para quem espera o teto: devolve a vaga que não cabe mais', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  outro(p, '_teto', 'x', 'geral')
  // Outro teste segura a vaga 2 esperando o teto.
  const r = await comConfigViva(p, eu.dir, noModo('global', 2, { teto: 1 }), (v, mudar) => {
    if (v === 1) {
      outro(p, 'global', 'y', 'geral', 2)
      mudar(noModo('global', 1, { teto: 1 }))
    }
    if (v === 3) {
      assert.deepEqual(vagasPresas(p), ['_teto/1', 'global/2'])
      soltarVaga(join(p.fila, 'global'), 2)
    }
    if (v === 5) soltarVaga(join(p.fila, '_teto'), 1)
  })
  assert.equal(r.code, 0)
})

test('troca enquanto espera a RAM: a vaga muda de fila e o aviso de RAM não repete', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  let ram = 1
  const r = await comConfigViva(
    p,
    eu.dir,
    noModo('projeto', 1, { ramMinGb: 4 }),
    (v, mudar) => {
      if (v === 2) mudar(noModo('global', 1, { ramMinGb: 4 }))
      if (v === 4) assert.deepEqual(vagasPresas(p), ['global/1'])
      if (v === 4) ram = 100
    },
    { ramLivre: async () => ram },
  )
  assert.equal(r.code, 0)
  assert.deepEqual(r.eventos, ['aguardando _teto', 'aguardando_ram', 'tempos'])
})

test('troca durante a leitura demorada da RAM: não lança na fila velha', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  let atual = noModo('projeto', 1, { ramMinGb: 4, esperaMaxS: 2 })
  const r = await comConfigViva(p, eu.dir, atual, () => {}, {
    lerConfig: () => atual,
    ramLivre: async () => {
      // A troca chega com a leitura em andamento, e a fila nova já está cheia.
      if (atual.modo === 'projeto') {
        outro(p, 'global', 'y', 'geral')
        atual = noModo('global', 1, { ramMinGb: 4, esperaMaxS: 2 })
      }
      return 100
    },
  })
  assert.equal(r.code, 75)
  assert.equal(r.eventos.at(-2), 'ocupada global')
  assert.deepEqual(vagasPresas(p), ['global/1'])
})

test('config ilegível depois da troca: fica o último modo lido', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  outro(p, '_teto', 'x', 'geral')
  let atual: ConfigFila | null = noModo('projeto', 1, { teto: 1 })
  const r = await comConfigViva(
    p,
    eu.dir,
    atual,
    v => {
      if (v === 2) atual = noModo('global', 1, { teto: 1 })
      if (v === 4) atual = null
      if (v === 6) {
        assert.deepEqual(vagasPresas(p), ['_teto/1', 'global/1'])
        soltarVaga(join(p.fila, '_teto'), 1)
      }
    },
    {
      lerConfig: () => {
        if (!atual) throw new Error('ilegível')
        return atual
      },
    },
  )
  assert.equal(r.code, 0)
})

test('SIGINT ou SIGTERM entre soltar a vaga antiga e pegar a nova: nada sobra', async () => {
  for (const [sinal, codigo] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    const p = paths(tmp())
    const eu = projetoTeste()
    outro(p, '_teto', 'x', 'geral')
    let trocou = false
    let interrompido = false
    const r = await comConfigViva(
      p,
      eu.dir,
      noModo('projeto', 1, { teto: 1 }),
      (v, mudar) => {
        if (v === 2) {
          trocou = true
          mudar(noModo('global', 1, { teto: 1 }))
        }
      },
      {
        // Primeiro aquecimento depois que a vaga antiga saiu: é a volta que pegaria a nova.
        aquecer: async () => {
          if (trocou && !interrompido && !existsSync(join(p.fila, eu.chave('projeto'), '1'))) {
            interrompido = true
            process.emit(sinal, sinal)
          }
        },
      },
    )
    assert.equal(r.code, codigo, sinal)
    assert.equal(interrompido, true, sinal)
    assert.deepEqual(vagasPresas(p), ['_teto/1'], sinal)
    assert.deepEqual(esperas(p), [], sinal)
  }
})

test('prazo estourado logo depois da troca: 75 sem sobra, com a fila atual no aviso', async () => {
  for (const cheia of [true, false]) {
    const p = paths(tmp())
    const eu = projetoTeste()
    outro(p, '_teto', 'x', 'geral')
    const r = await comConfigViva(p, eu.dir, noModo('projeto', 1, { teto: 1, esperaMaxS: 2 }), (v, mudar) => {
      if (v !== 8) return
      if (cheia) outro(p, 'global', 'y', 'geral')
      mudar(noModo('global', 1, { teto: 1, esperaMaxS: 2 }))
    })
    assert.equal(r.code, 75)
    assert.equal(r.eventos.at(-2), cheia ? 'ocupada global' : 'ocupada _teto')
    assert.deepEqual(vagasPresas(p), cheia ? ['_teto/1', 'global/1'] : ['_teto/1'])
    assert.deepEqual(esperas(p), [])
  }
})

test('histórico grava as vagas do modo vigente ao lançar', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  outro(p, eu.chave('projeto'), eu.nome, eu.recurso)
  const r = await comConfigViva(p, eu.dir, noModo('projeto'), (v, mudar) => {
    if (v === 2) mudar(cfg({ modo: 'global', vagas: 7, esperaMaxS: 30 }))
  })
  assert.equal(r.code, 0)
  assert.equal(JSON.parse(historico(p)).vagas, 7)
})

/** Sobe `fila-filho.ts` (config lida de `arquivo` a cada volta); `solta` segura o teste até o arquivo existir. */
function subirFilho(home: string, dir: string, log: string, arquivo: string, solta = '', env: Record<string, string> = {}) {
  return new Promise<number>((res, rej) => {
    const c = spawn(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', join(import.meta.dirname, 'fila-filho.ts'), home, dir, log, arquivo],
      { stdio: 'inherit', env: { ...envCasa(home), SOLTA: solta, ...env } },
    )
    c.on('error', rej)
    c.on('close', code => res(code ?? -1))
  })
}

async function ate(condicao: () => boolean, ms = 15_000) {
  const fim = Date.now() + ms
  while (!condicao()) {
    assert.ok(Date.now() < fim, 'a condição não aconteceu a tempo')
    await new Promise(r => setTimeout(r, 25))
  }
}

test('processos reais: quem já rodava na fila antiga conta na nova, nunca dois juntos', async () => {
  const home = tmp()
  const p = paths(home)
  const log = arquivos(tmp(), { 'log.txt': '' })
  const registro = join(log, 'log.txt')
  const arquivo = join(tmp(), 'fila.json')
  const solta = join(tmp(), 'solta')
  const gravar = (c: ConfigFila) => gravarAtomico(arquivo, JSON.stringify(c))
  const a = projetoTeste('proj-a', 'a_testing')
  const b = projetoTeste('proj-b', 'b_testing')
  const c = projetoTeste('proj-c', 'c_testing')
  gravar(noModo('projeto', 1, { teto: 10 }))
  const filhos = [subirFilho(home, a.dir, registro, arquivo, solta)]
  try {
    await ate(() => readFileSync(registro, 'utf8') === 'in\n')
    filhos.push(subirFilho(home, a.dir, registro, arquivo))
    await ate(() => esperas(p).length === 1)
    gravar(noModo('global', 1, { teto: 10 }))
    filhos.push(subirFilho(home, b.dir, registro, arquivo), subirFilho(home, c.dir, registro, arquivo))
    await ate(() => esperas(p).length === 3 || readFileSync(registro, 'utf8') !== 'in\n')
    assert.equal(readFileSync(registro, 'utf8'), 'in\n')
  } finally {
    writeFileSync(solta, '')
    await Promise.all(filhos)
  }
  assert.deepEqual(await Promise.all(filhos), [0, 0, 0, 0])
  assert.equal(readFileSync(registro, 'utf8'), 'in\nout\n'.repeat(4))
})

test('processos reais: modo alternando durante a espera nunca passa do limite', async () => {
  const home = tmp()
  const registro = join(arquivos(tmp(), { 'log.txt': '' }), 'log.txt')
  const arquivo = join(tmp(), 'fila.json')
  const eu = projetoTeste()
  let i = 0
  const gravar = () => gravarAtomico(arquivo, JSON.stringify(noModo(MODOS[i++ % MODOS.length], 1, { teto: 10 })))
  gravar()
  const troca = setInterval(gravar, 60)
  try {
    const filhos: Promise<number>[] = []
    // Partida escalonada: cada um lê um modo diferente ao entrar.
    for (let n = 0; n < 5; n++) {
      filhos.push(subirFilho(home, eu.dir, registro, arquivo))
      await new Promise(r => setTimeout(r, 90))
    }
    assert.deepEqual(await Promise.all(filhos), [0, 0, 0, 0, 0])
  } finally {
    clearInterval(troca)
  }
  assert.equal(readFileSync(registro, 'utf8'), 'in\nout\n'.repeat(5))
  assert.deepEqual(vagasPresas(paths(home)), [])
})

test('processos reais: dois esperando o teto em filas de projeto trocam para global 1 sem se travar', async () => {
  const home = tmp()
  const p = paths(home)
  const registro = join(arquivos(tmp(), { 'log.txt': '' }), 'log.txt')
  const arquivo = join(tmp(), 'fila.json')
  const gravar = (c: ConfigFila) => gravarAtomico(arquivo, JSON.stringify(c))
  gravar(noModo('projeto', 1, { teto: 1 }))
  ocupar(p.fila, '_teto', 1, process.pid)
  const filhos = ['a', 'b'].map(n => subirFilho(home, projetoTeste(`proj-${n}`, `${n}_testing`).dir, registro, arquivo))
  try {
    await ate(() => esperas(p).length === 2 && vagasPresas(p).length === 3)
    gravar(noModo('global', 1, { teto: 2 }))
  } finally {
    soltarVaga(join(p.fila, '_teto'), 1)
    await Promise.all(filhos)
  }
  assert.deepEqual(await Promise.all(filhos), [0, 0])
  assert.equal(readFileSync(registro, 'utf8'), 'in\nout\n'.repeat(2))
})

test('teto 4 → 1 com as quatro vagas ocupadas: o próximo espera até não sobrar nenhuma', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  for (const v of [1, 2, 3, 4]) outro(p, '_teto', 'x', 'geral', v)
  let voltas = 0
  const r = await comConfigViva(p, eu.dir, noModo('global', 1, { teto: 4 }), (v, mudar) => {
    voltas = v
    if (v === 1) mudar(noModo('global', 1, { teto: 1 }))
    if (v < 2 || v > 5) return
    // Sai um por volta, a partir da vaga 1; nenhuma é retomada enquanto sobrar alguém.
    const ficam = [1, 2, 3, 4].slice(v - 2).map(n => `_teto/${n}`)
    assert.deepEqual(vagasPresas(p), [...ficam, 'global/1'])
    soltarVaga(join(p.fila, '_teto'), v - 1)
  })
  assert.equal(r.code, 0)
  assert.equal(voltas, 5)
})

test('teto cheio só por uma vaga acima dele: não toma a vaga nem lê a RAM', async () => {
  const p = paths(tmp())
  outro(p, '_teto', 'x', 'geral', 3)
  let leituras = 0
  const r = await comConfigViva(p, tmp(), noModo('global', 1, { teto: 1, ramMinGb: 4, esperaMaxS: 2 }), () => {}, {
    ramLivre: async () => {
      leituras++
      return 100
    },
  })
  assert.equal([r.code, leituras].join(), '75,0')
})

test('teto cheio na hora da leitura da RAM e vaga abrindo logo depois: sem leitura não lança', async () => {
  const p = paths(tmp())
  const eu = projetoTeste()
  ocupar(p.fila, '_teto', 1, pidMorto(), { filho: FILHO })
  let consultas = 0
  // Vivo até a primeira consulta feita já com a vaga da fila tomada; daí em diante a vaga do teto está aberta.
  const orfao = () => !existsSync(join(p.fila, 'global', '1')) || ++consultas === 1
  const c = noModo('global', 1, { teto: 1, ramMinGb: 4, esperaMaxS: 2 })
  const r = await comConfigViva(p, eu.dir, c, () => {}, { orfao, ramLivre: async () => 1 })
  assert.equal(r.code, 75)
  assert.ok(r.eventos.includes('aguardando_ram'))
})

test('o registro de espera mantém o início quando a fila abre, com ou sem troca, e o teto está cheio', async () => {
  for (const troca of [true, false]) {
    const p = paths(tmp())
    const eu = projetoTeste()
    const fila = eu.chave('projeto')
    outro(p, fila, eu.nome, eu.recurso)
    outro(p, '_teto', 'x', 'geral')
    const inicios = new Set<number>()
    const r = await comConfigViva(p, eu.dir, noModo('projeto', 1, { teto: 1 }), (v, mudar) => {
      inicios.add(minhaEspera(p).inicio)
      if (v === 2 && troca) mudar(noModo('global', 2, { teto: 1 }))
      if (v === 2 && !troca) soltarVaga(join(p.fila, fila), 1)
      if (v === 4) soltarVaga(join(p.fila, '_teto'), 1)
    })
    assert.equal(r.code, 0, `troca ${troca}`)
    assert.equal(inicios.size, 1, `troca ${troca}`)
  }
})

/** Trava da decisão de contar e publicar vaga. */
const decisao = (p: ReturnType<typeof paths>) => join(p.fila, '.decisao')
const ocultas = (p: ReturnType<typeof paths>) => readdirSync(p.fila).filter(n => n.startsWith('.'))
const fases = ['fila', 'teto'] as const

/** Aquecimento que roda `fazer` quando começa a primeira volta da fase (o 1º aquecimento é o da entrada). */
function naFase(fase: (typeof fases)[number], fazer: () => void) {
  let chamadas = 0
  return async () => {
    if (++chamadas === (fase === 'fila' ? 2 : 3)) fazer()
  }
}

test('trava da decisão de dono morto é recuperada', async () => {
  const p = paths(tmp())
  assert.ok(publicar(decisao(p), { pid: pidMorto() }))
  const r = await comConfigViva(p, tmp(), noModo('global'), () => {})
  assert.equal(r.code, 0)
  assert.deepEqual(ocultas(p), [])
})

test('trava da decisão ocupada além do limite: não toma vaga e tenta na volta seguinte (fila e teto)', async () => {
  for (const fase of fases) {
    const p = paths(tmp())
    const eu = projetoTeste()
    const segurar = () => assert.ok(publicar(decisao(p), { pid: process.ppid }))
    if (fase === 'fila') segurar()
    else outro(p, '_teto', 'x', 'geral')
    const presas: string[][] = []
    const r = await comConfigViva(p, eu.dir, noModo('global', 1, { teto: 1 }), v => {
      presas.push(vagasPresas(p))
      if (fase === 'teto' && v === 1) {
        segurar()
        soltarVaga(join(p.fila, '_teto'), 1)
      }
      if (v === (fase === 'fila' ? 2 : 3)) retirar(decisao(p))
    })
    assert.equal(r.code, 0, fase)
    assert.deepEqual(presas, fase === 'fila' ? [[], []] : [['_teto/1', 'global/1'], ['global/1'], ['global/1']], fase)
    assert.deepEqual(ocultas(p), [], fase)
  }
})

test('SIGINT ou SIGTERM enquanto a decisão espera a trava: nada sobra (fila e teto)', async () => {
  for (const [sinal, codigo] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    for (const fase of fases) {
      const p = paths(tmp())
      const eu = projetoTeste()
      outro(p, '_teto', 'x', 'geral')
      const aquecer = naFase(fase, () => {
        assert.ok(publicar(decisao(p), { pid: process.ppid }))
        // A trava abre junto com o sinal: a decisão tem de conferi-lo antes de publicar.
        setTimeout(() => {
          soltarVaga(join(p.fila, '_teto'), 1)
          process.emit(sinal, sinal)
          retirar(decisao(p))
        }, 100)
      })
      const r = await comConfigViva(p, eu.dir, noModo('global', 1, { teto: 1 }), () => {}, { aquecer })
      assert.equal(r.code, codigo, `${sinal} ${fase}`)
      assert.deepEqual(vagasPresas(p), [], `${sinal} ${fase}`)
      assert.deepEqual(esperas(p), [], `${sinal} ${fase}`)
      assert.deepEqual(ocultas(p), [], `${sinal} ${fase}`)
    }
  }
})

test('prazo estourado com a trava da decisão ocupada: 75 sem vaga nem espera (fila e teto)', async () => {
  for (const fase of fases) {
    const p = paths(tmp())
    const eu = projetoTeste()
    outro(p, '_teto', 'x', 'geral')
    const aquecer = naFase(fase, () => {
      assert.ok(publicar(decisao(p), { pid: process.ppid }))
      soltarVaga(join(p.fila, '_teto'), 1)
    })
    const r = await comConfigViva(p, eu.dir, noModo('global', 1, { teto: 1, esperaMaxS: 1 }), () => {}, { aquecer })
    assert.equal(r.code, 75, fase)
    assert.equal(r.eventos.at(-2), fase === 'fila' ? 'ocupada global' : 'ocupada _teto', fase)
    assert.deepEqual(vagasPresas(p), [], fase)
    assert.deepEqual(esperas(p), [], fase)
    assert.deepEqual(ocultas(p), ['.decisao'], 'só a trava do outro')
  }
})

const leituras = (arquivo: string) => (existsSync(`${arquivo}.leituras`) ? readFileSync(`${arquivo}.leituras`, 'utf8').length : 0)
const pausa = (ms: number) => new Promise(r => setTimeout(r, ms))

// `lidas`: leitura da config que antecede a publicação em disputa (entrada, decisão da fila, decisão do teto); o primeiro
// está com o limite antigo na mão e ainda não publicou.
for (const { nome, antes, depois, lidas } of [
  { nome: 'teto 2 → 1', antes: noModo('projeto', 1, { teto: 2 }), depois: noModo('projeto', 1, { teto: 1 }), lidas: 3 },
  { nome: 'vagas da fila 2 → 1', antes: noModo('global', 2), depois: noModo('global', 1), lidas: 2 },
]) {
  test(`processos reais: ${nome} entre a leitura de um e a do outro nunca passa do limite novo`, async () => {
    const home = tmp()
    const registro = join(arquivos(tmp(), { 'log.txt': '' }), 'log.txt')
    const arquivo = join(tmp(), 'fila.json')
    const solta = join(tmp(), 'solta')
    gravarAtomico(arquivo, JSON.stringify(antes))
    const a = projetoTeste('proj-a', 'a_testing')
    const b = projetoTeste('proj-b', 'b_testing')
    const filhos = [subirFilho(home, a.dir, registro, arquivo, solta, { ATRASO: '1500' })]
    try {
      await ate(() => leituras(arquivo) >= lidas)
      gravarAtomico(arquivo, JSON.stringify(depois))
      filhos.push(subirFilho(home, b.dir, registro, arquivo, solta))
      await ate(() => readFileSync(registro, 'utf8') !== '')
      await pausa(2000)
      assert.equal(readFileSync(registro, 'utf8'), 'in\n')
    } finally {
      writeFileSync(solta, '')
      await Promise.all(filhos)
    }
    assert.deepEqual(await Promise.all(filhos), [0, 0])
    assert.equal(readFileSync(registro, 'utf8'), 'in\nout\n'.repeat(2))
  })
}

/** Vaga com `info.json` que não se lê, como no Windows enquanto o dono o regrava. */
function ilegivel(p: ReturnType<typeof paths>, chave: string, vaga: number) {
  const dir = join(p.fila, chave, String(vaga))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'info.json'), '{')
  return dir
}

const comRam = { ramLivre: async () => 6 }
for (const { nome, modo = 'global', extra = {}, opcoes = {}, ocupar: montar } of [
  { nome: 'no teto, índice alto', ocupar: p => ilegivel(p, '_teto', 3), extra: { teto: 1 } },
  {
    nome: 'no teto, índice baixo',
    extra: { teto: 2 },
    ocupar: p => {
      outro(p, '_teto', 'x', 'geral', 3)
      return ilegivel(p, '_teto', 1)
    },
  },
  { nome: 'na própria fila, acima do limite', ocupar: p => ilegivel(p, 'global', 3) },
  { nome: 'em outra pasta, modo global', ocupar: p => ilegivel(p, 'proj-x', 1) },
  { nome: 'em outra pasta, modo banco', modo: 'banco', ocupar: p => ilegivel(p, 'global', 1) },
  { nome: 'em outra pasta, modo projeto', modo: 'projeto', ocupar: p => ilegivel(p, 'global', 1) },
  { nome: 'como teste recente na RAM', extra: { ramMinGb: 4 }, opcoes: comRam, ocupar: p => ilegivel(p, '_teto', 1) },
] as {
  nome: string
  modo?: Modo
  extra?: Partial<ConfigFila>
  opcoes?: Partial<Parameters<typeof rodarNaFila>[0]>
  ocupar: (p: ReturnType<typeof paths>) => string
}[]) {
  test(`info ilegível conta enquanto a pasta é recente e deixa de contar quando velha: ${nome}`, async () => {
    const p = paths(tmp())
    const eu = projetoTeste()
    const dir = montar(p)
    let voltas = 0
    const r = await comConfigViva(
      p,
      eu.dir,
      noModo(modo, 1, extra),
      v => {
        voltas = v
        if (v !== 4) return
        const antes = new Date(Date.now() - 60_000)
        utimesSync(dir, antes, antes)
      },
      opcoes,
    )
    assert.equal(r.code, 0)
    assert.equal(voltas, 4)
  })
}

for (const { nome, modo, pasta, vaga } of [
  { nome: 'em outra pasta, modo global', modo: 'global', pasta: 'proj-x', vaga: 1 },
  { nome: 'em outra pasta, modo banco', modo: 'banco', pasta: 'global', vaga: 1 },
  { nome: 'em outra pasta, modo projeto', modo: 'projeto', pasta: 'global', vaga: 1 },
  { nome: 'na própria fila, acima do limite', modo: 'global', pasta: 'global', vaga: 3 },
] as const) {
  test(`vaga segurada com info ilegível ${nome}: mantém a vaga e não toma o teto`, async () => {
    const p = paths(tmp())
    const eu = projetoTeste()
    outro(p, '_teto', 'x', 'geral')
    let dir = ''
    let voltas = 0
    const r = await comConfigViva(p, eu.dir, noModo(modo, 1, { teto: 1 }), v => {
      voltas = v
      assert.ok(existsSync(join(p.fila, eu.chave(modo), '1')), `volta ${v}: a vaga segurada saiu`)
      if (v === 1) {
        dir = ilegivel(p, pasta, vaga)
        soltarVaga(join(p.fila, '_teto'), 1)
      }
      if (v !== 4) return
      const antes = new Date(Date.now() - 60_000)
      utimesSync(dir, antes, antes)
    })
    assert.equal(r.code, 0)
    assert.equal(voltas, 4)
  })
}

for (const comVaga of [false, true]) {
  test(`pasta que some entre listar e ler não conta (${comVaga ? 'com' : 'sem'} vaga segurada)`, async () => {
    const p = paths(tmp())
    const eu = projetoTeste()
    ocupar(p.fila, 'proj-x', 1, pidMorto(), { filho: FILHO })
    if (comVaga) outro(p, '_teto', 'x', 'geral')
    const c = noModo('projeto', 1, { teto: 1 })
    const some = join(p.fila, 'proj-x', '2')
    const minha = join(p.fila, eu.chave('projeto'), '1')
    const comMinha: boolean[] = []
    let sumicos = 0
    let voltas = 0
    const r = await comConfigViva(
      p,
      eu.dir,
      c,
      v => {
        voltas = v
        if (comVaga && v === 1) soltarVaga(join(p.fila, '_teto'), 1)
      },
      {
        // A consulta do órfão da vaga 1 cai entre a listagem da pasta e a leitura da 2: ela some ali.
        orfao: () => {
          rmSync(some, { recursive: true, force: true })
          return true
        },
        lerConfig: () => {
          const segurando = existsSync(minha)
          comMinha.push(segurando)
          if (comVaga ? segurando && sumicos++ === 0 : true) publicar(some, { pid: process.ppid })
          return c
        },
      },
    )
    assert.equal(r.code, 0)
    assert.equal(voltas, comVaga ? 1 : 0)
    assert.deepEqual(comMinha, comVaga ? [false, true, true] : [false, true])
  })
}

test('processos reais: dois juntos com RAM para um só, um lança e o outro espera', async () => {
  const home = tmp()
  const registro = join(arquivos(tmp(), { 'log.txt': '' }), 'log.txt')
  const arquivo = join(tmp(), 'fila.json')
  const solta = join(tmp(), 'solta')
  gravarAtomico(arquivo, JSON.stringify(noModo('projeto', 1, { teto: 3, ramMinGb: 4 })))
  // 6 GB livres cobrem um teste; o segundo tem de descontar o primeiro: 6 - 4 < 4.
  const filhos = ['a', 'b'].map(n =>
    subirFilho(home, projetoTeste(`proj-${n}`, `${n}_testing`).dir, registro, arquivo, solta, { ATRASO: '1000', RAM: '6' }),
  )
  try {
    await ate(() => readFileSync(registro, 'utf8') !== '')
    await pausa(3000)
    assert.equal(readFileSync(registro, 'utf8'), 'in\n')
  } finally {
    writeFileSync(solta, '')
    await Promise.all(filhos)
  }
  assert.deepEqual(await Promise.all(filhos), [0, 0])
  assert.equal(readFileSync(registro, 'utf8'), 'in\nout\n'.repeat(2))
})
