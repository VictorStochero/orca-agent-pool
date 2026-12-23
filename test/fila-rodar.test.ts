import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { HISTORICO_MAX_BYTES } from '../src/core/fila/historico.ts'
import { orfaoVivo } from '../src/core/fila/orfao.ts'
import { chaveFila, nomeProjeto } from '../src/core/fila/recurso.ts'
import { type EventoFila, rodarNaFila } from '../src/core/fila/rodar.ts'
import { listarTestes, soltarVaga } from '../src/core/fila/travas.ts'
import { paths } from '../src/core/paths.ts'
import type { ConfigFila } from '../src/core/tipos.ts'
import { type InfoTrava, publicar } from '../src/core/trava.ts'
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
  const filho = spawn(
    process.execPath,
    // Neto `node`, não execPath: o CLI limpa ELECTRON_RUN_AS_NODE e, no `orca plugin test`, abriria o app.
    ['--experimental-strip-types', '--no-warnings', main, 'test', '--', 'node', '-e', script],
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
