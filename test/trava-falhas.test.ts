// Como as travas entre processos falham: decisão da fila, gravação da config e reserva de agentes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs, { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { atualizarConfig, carregar } from '../src/core/config.ts'
import { aplicar } from '../src/core/config-chaves.ts'
import { type OpcoesRodar, rodarNaFila } from '../src/core/fila/rodar.ts'
import { paths } from '../src/core/paths.ts'
import { pegar, recuperar, soltar } from '../src/core/pool/vagas.ts'
import type { ConfigFila } from '../src/core/tipos.ts'
import {
  adquirir,
  comTrava,
  emUso,
  esperar,
  lerInfo,
  pastas,
  publicar,
  publicarArquivos,
  retirar,
  TravaOcupada,
  tirarTravaMorta,
  vivoPadrao,
} from '../src/core/trava.ts'
import { pidMorto, tmp } from './fila-util.ts'
import { cfg, conta } from './helpers/pool.ts'

/** Idade aparente de `dir` em segundos; negativa = relógio do arquivo no futuro. */
function envelhecer(dir: string, s: number) {
  const em = new Date(Date.now() - s * 1000)
  utimesSync(dir, em, em)
}

/** Trava de outro processo (por padrão vivo: o runner), com `s` segundos de idade. */
function alheia(dir: string, s = 0, pid = process.ppid) {
  assert.ok(publicar(dir, { pid, marca: 'outro' }))
  envelhecer(dir, s)
}

function ilegivel(dir: string) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'info.json'), '{')
}

/** O que outro processo faz quando a trava passa do prazo: retira e toma. */
function tomar(dir: string) {
  retirar(dir)
  alheia(dir)
}

const pendente = async (r: Promise<unknown>) => (await Promise.race([r, esperar(0).then(() => 'pendente')])) === 'pendente'

const fila: ConfigFila = { modo: 'global', vagas: 1, vagasPorProjeto: 1, teto: 1, processos: 8, esperaMaxS: 3 }
const naFila = (p: ReturnType<typeof paths>, extra: Partial<OpcoesRodar> = {}) =>
  rodarNaFila({ dir: tmp(), comando: [process.execPath, '-e', '0'], config: fila, p, env: {}, ...extra })

/** As três travas, cada uma pela operação pública que a usa; `prazo` em segundos. */
const travas: { nome: string; prazo: number; montar: () => { dir: string; usar: () => Promise<'entrou' | 'ocupada'> } }[] = [
  {
    nome: 'decisão da fila',
    prazo: 30,
    montar: () => {
      const p = paths(tmp())
      return { dir: join(p.fila, '.decisao'), usar: async () => ((await naFila(p)) === 0 ? 'entrou' : 'ocupada') }
    },
  },
  {
    nome: 'config',
    prazo: 60,
    montar: () => {
      const p = paths(tmp())
      const usar = () =>
        atualizarConfig(p, c => aplicar(c, { 'fila.vagas': '5' })).then(
          () => 'entrou' as const,
          () => 'ocupada' as const,
        )
      return { dir: `${p.config}.lock`, usar }
    },
  },
  {
    nome: 'pool de agentes',
    prazo: 60,
    montar: () => {
      const p = paths(tmp())
      const usar = async () => ((await pegar(p, cfg([conta('a')]), 'a', 'ctx_1')) === 'ok' ? 'entrou' : 'ocupada')
      return { dir: join(p.vagas, '.maquina'), usar }
    },
  },
]

for (const { nome, prazo, montar } of travas) {
  test(`${nome}: trava de dono morto é recuperada`, async () => {
    const { dir, usar } = montar()
    alheia(dir, 0, pidMorto())
    assert.equal(await usar(), 'entrou')
  })

  test(`${nome}: dono vivo é respeitado antes do prazo de ${prazo} s, no passado ou no futuro`, async () => {
    for (const idade of [prazo - 10, -(prazo - 10)]) {
      const { dir, usar } = montar()
      alheia(dir, idade)
      const r = usar()
      await esperar(300)
      assert.equal(await pendente(r), true, `idade ${idade}`)
      assert.equal(lerInfo(dir)?.marca, 'outro', `idade ${idade}`)
      retirar(dir)
      assert.equal(await r, 'entrou', `idade ${idade}`)
    }
  })

  test(`${nome}: passado o prazo de ${prazo} s, no passado ou no futuro, sai mesmo com o dono vivo`, async () => {
    for (const idade of [prazo + 10, -(prazo + 10)]) {
      const { dir, usar } = montar()
      alheia(dir, idade)
      assert.equal(await usar(), 'entrou', `idade ${idade}`)
      assert.equal(existsSync(dir), false, `idade ${idade}`)
    }
  })

  test(`${nome}: info.json ilegível é respeitado enquanto recente e sai quando velho`, async () => {
    const { dir, usar } = montar()
    ilegivel(dir)
    const r = usar()
    await esperar(300)
    assert.equal(await pendente(r), true)
    envelhecer(dir, 10)
    assert.equal(await r, 'entrou')
  })
}

test('decisão da fila: quem perde a trava no meio não publica vaga nem apaga a do outro (fila e teto)', async () => {
  for (const [alvo, esperado] of [
    [1, 'outro 0 0'],
    [2, 'outro 1 0'],
  ] as const) {
    const p = paths(tmp())
    const dir = join(p.fila, '.decisao')
    let leituras = 0
    const vistas: string[] = []
    const code = await naFila(p, {
      lerConfig: () => {
        if (++leituras === alvo) tomar(dir)
        return fila
      },
      dormir: async () => {
        vistas.push(`${lerInfo(dir)?.marca} ${pastas(join(p.fila, 'global')).length} ${pastas(join(p.fila, '_teto')).length}`)
        retirar(dir)
      },
    })
    assert.deepEqual(vistas, [esperado])
    assert.equal(code, 0)
  }
})

test('decisão da fila: quem perde a trava entre conferir e publicar desfaz a vaga (fila e teto)', async () => {
  for (const [alvo, esperado] of [
    [1, 'outro 0 0'],
    [2, 'outro 1 0'],
  ] as const) {
    const p = paths(tmp())
    const dir = join(p.fila, '.decisao')
    let publicacoes = 0
    const vistas: string[] = []
    const code = await naFila(p, {
      // A hora da vaga é lida depois da conferência e antes da publicação.
      agora: () => {
        if (existsSync(dir) && ++publicacoes === alvo) tomar(dir)
        return Date.now()
      },
      dormir: async () => {
        vistas.push(`${lerInfo(dir)?.marca} ${pastas(join(p.fila, 'global')).length} ${pastas(join(p.fila, '_teto')).length}`)
        retirar(dir)
      },
    })
    assert.deepEqual(vistas, [esperado])
    assert.equal(code, 0)
  }
})

test('decisão da fila: quem perde a trava não devolve a vaga nessa volta', async () => {
  const p = paths(tmp())
  const dir = join(p.fila, '.decisao')
  let leituras = 0
  const vistas: boolean[] = []
  const code = await naFila(p, {
    // Na 2ª decisão o modo muda (a vaga global deixa de valer) e a trava é perdida.
    lerConfig: () => {
      if (++leituras === 2) tomar(dir)
      return leituras < 2 ? fila : { ...fila, modo: 'projeto' }
    },
    dormir: async () => {
      vistas.push(existsSync(join(p.fila, 'global', '1')))
      retirar(dir)
    },
  })
  assert.deepEqual(vistas, [true])
  assert.equal(code, 0)
})

test('quem chega depois de outro recuperar a trava velha deixa a nova', async () => {
  const dir = join(tmp(), 'lock')
  alheia(dir, 40)
  let primeira = true
  // O outro recupera entre esta tentativa ver a trava velha e retirá-la.
  const vivo = () => {
    if (primeira) tomar(dir)
    primeira = false
    return true
  }
  assert.equal(await adquirir(dir, 100, vivo, 30_000), false)
  assert.equal(lerInfo(dir)?.marca, 'outro')
})

test('config: quem perde a trava no meio não grava nem apaga a do outro', async () => {
  const p = paths(tmp())
  const dir = `${p.config}.lock`
  await atualizarConfig(p, c => aplicar(c, { 'fila.vagas': '3' }))
  const gravacao = atualizarConfig(p, c => {
    tomar(dir)
    return aplicar(c, { 'fila.vagas': '5' })
  })
  await assert.rejects(gravacao, /andamento/)
  assert.equal(carregar(p).fila.vagas, 3)
  assert.equal(lerInfo(dir)?.marca, 'outro')
})

test('pool de agentes: quem perde a trava no meio não reserva nem apaga a do outro', async () => {
  const p = paths(tmp())
  const dir = join(p.vagas, '.maquina')
  const a = conta('a')
  let perder = true
  // `vagas` só é lido com a trava na mão: é o ponto de tomá-la.
  Object.defineProperty(a, 'vagas', {
    get: () => {
      if (perder) tomar(dir)
      perder = false
      return 1
    },
  })
  assert.equal(await pegar(p, cfg([a]), 'a', 'ctx_1'), 'cheio')
  assert.deepEqual(
    readdirSync(p.vagas).filter(n => /\.lock\d+$/.test(n)),
    [],
  )
  assert.equal(lerInfo(dir)?.marca, 'outro')
})

test('pool de agentes: quem perde a trava entre conferir e reservar desfaz a reserva', async () => {
  const p = paths(tmp())
  const dir = join(p.vagas, '.maquina')
  // `desde` é formatado depois da conferência e antes da publicação.
  const agora = {
    toString: () => {
      tomar(dir)
      return '1'
    },
  } as unknown as number
  assert.equal(await pegar(p, cfg([conta('a')]), 'a', 'ctx_1', agora), 'cheio')
  assert.deepEqual(
    readdirSync(p.vagas).filter(n => /\.lock\d+$/.test(n)),
    [],
  )
  assert.equal(lerInfo(dir)?.marca, 'outro')
})

/** Seis processos sobre uma trava velha, com ou sem a sobra de uma retirada de processo morto. */
async function seisProcessos(comSobra: boolean) {
  const base = tmp()
  const dir = join(base, 'lock')
  const log = join(tmp(), 'log')
  writeFileSync(log, '')
  alheia(dir, 40)
  if (comSobra) assert.ok(publicar(join(base, '.retirando-lock'), { pid: pidMorto() }))
  const modulo = pathToFileURL(join(import.meta.dirname, '../src/core/trava.ts')).href
  const filho = `const { comTrava, esperar } = await import(${JSON.stringify(modulo)})
const { appendFileSync } = await import('node:fs')
const marcar = s => appendFileSync(${JSON.stringify(log)}, s)
await comTrava(${JSON.stringify(dir)}, 20000, async () => { marcar('in\\n'); await esperar(150); marcar('out\\n') }, 30000)`
  const args = ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', filho]
  const subir = () => new Promise(res => spawn(process.execPath, args, { stdio: 'inherit' }).on('close', res))
  assert.deepEqual(await Promise.all(Array.from({ length: 6 }, subir)), [0, 0, 0, 0, 0, 0])
  assert.equal(readFileSync(log, 'utf8'), 'in\nout\n'.repeat(6))
}

test('vários processos recuperando a mesma trava velha: um de cada vez', () => seisProcessos(false))

test('vários processos com a sobra de retirada de um morto: um de cada vez (3 rodadas)', async () => {
  for (let i = 0; i < 3; i++) await seisProcessos(true)
})

test('o mesmo processo que readquiriu: a soltura antiga não apaga a aquisição nova', async () => {
  const dir = join(tmp(), 'lock')
  await comTrava(dir, 1000, async () => {
    envelhecer(dir, 40)
    assert.equal(await adquirir(dir, 1000, vivoPadrao, 30_000), true)
  })
  assert.equal(lerInfo(dir)?.pid, process.pid)
})

test('soltura com a retirada ocupada por um instante: tenta de novo e solta', async () => {
  const base = tmp()
  const retirando = join(base, '.retirando-lock')
  await comTrava(join(base, 'lock'), 1000, () => {
    assert.ok(publicar(retirando, { pid: process.ppid }))
    setTimeout(() => retirar(retirando), 100)
  })
  assert.equal(existsSync(join(base, 'lock')), false)
})

test('soltura que falha não prende ninguém: a que sobra sai pelo prazo', async () => {
  const base = tmp()
  const dir = join(base, 'lock')
  const retirando = join(base, '.retirando-lock')
  const feito = await comTrava(dir, 1000, () => {
    assert.ok(publicar(retirando, { pid: process.ppid }))
    return 'feito'
  })
  assert.equal(feito, 'feito')
  assert.equal(existsSync(dir), true)
  await assert.rejects(
    comTrava(dir, 50, () => 1),
    TravaOcupada,
  )
  retirar(retirando)
  envelhecer(dir, 70)
  assert.equal(await comTrava(dir, 1000, () => 'de novo'), 'de novo')
  assert.equal(existsSync(dir), false)
})

// Como root a permissão não barra a escrita; no Windows o chmod de pasta não vale.
const semPermissao = process.platform === 'win32' || process.getuid?.() === 0

test('soltura sem permissão de escrita não lança nem perde o resultado', { skip: semPermissao }, async () => {
  const base = tmp()
  try {
    assert.equal(
      await comTrava(join(base, 'lock'), 1000, () => {
        chmodSync(base, 0o555)
        return 'feito'
      }),
      'feito',
    )
  } finally {
    chmodSync(base, 0o755)
  }
})

test('sinal enquanto a trava da decisão é solta: o teste não é lançado e nada sobra', async () => {
  const p = paths(tmp())
  const retirando = join(p.fila, '.retirando-.decisao')
  const marcador = join(tmp(), 'rodou')
  let leituras = 0
  const code = await naFila(p, {
    comando: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marcador)}, '')`],
    lerConfig: () => {
      // 2ª decisão: a que toma o teto. A soltura fica esperando a retirada, e o sinal chega nesse intervalo.
      if (++leituras === 2) {
        assert.ok(publicar(retirando, { pid: process.ppid }))
        setTimeout(() => {
          process.emit('SIGINT', 'SIGINT')
          retirar(retirando)
        }, 100)
      }
      return fila
    },
  })
  assert.equal(code, 130)
  assert.equal(existsSync(marcador), false)
  assert.deepEqual([...pastas(join(p.fila, 'global')), ...pastas(join(p.fila, '_teto'))], [])
})

test('relógio no futuro não prende info.json ilegível nem sobra de retirada', async () => {
  const dir = join(tmp(), 'lock')
  ilegivel(dir)
  envelhecer(dir, -600)
  assert.equal(await comTrava(dir, 200, () => 'entrou'), 'entrou')

  const base = join(tmp(), 'q')
  const retirando = join(base, '.retirando-1')
  assert.ok(publicar(retirando, { pid: 11 }))
  envelhecer(retirando, -600)
  tirarTravaMorta(join(base, '1'), null)
  assert.equal(existsSync(retirando), false)
})

test('pasta que sumiu não está em uso', () => {
  assert.equal(emUso(join(tmp(), 'sumiu')), false)
})

const sobraDe = (dir: string) => join(dirname(dir), `.retirando-${basename(dir)}`)

for (const { nome, montar } of travas) {
  test(`${nome}: sobra de retirada de processo morto não impede soltar`, async () => {
    const { dir, usar } = montar()
    assert.ok(publicar(sobraDe(dir), { pid: pidMorto() }))
    assert.equal(await usar(), 'entrou')
    assert.deepEqual([existsSync(dir), existsSync(sobraDe(dir))], [false, false])
  })

  test(`${nome}: sobra de retirada de processo vivo é respeitada`, async () => {
    const { dir, usar } = montar()
    assert.ok(publicar(sobraDe(dir), { pid: process.ppid }))
    await usar()
    assert.deepEqual([existsSync(dir), existsSync(sobraDe(dir))], [true, true])
  })
}

test('trava de dono morto com sobra de retirada de morto: recuperada sem esperar os 5 s', async () => {
  const dir = join(tmp(), 'lock')
  alheia(dir, 0, pidMorto())
  assert.ok(publicar(sobraDe(dir), { pid: pidMorto() }))
  assert.equal(await adquirir(dir, 1000), true)
})

/** Troca uma função de `node:fs` também nos imports nomeados já feitos, até o fim do teste. */
function trocarFs<K extends 'readFileSync' | 'renameSync' | 'rmSync' | 'writeFileSync'>(
  t: TestContext,
  nome: K,
  nova: (original: (typeof fs)[K]) => (...args: never[]) => unknown,
) {
  const troca = t.mock.method(fs, nome, nova(fs[nome]) as (typeof fs)[K])
  syncBuiltinESMExports()
  t.after(() => {
    troca.mock.restore()
    syncBuiltinESMExports()
  })
}

const preso = () => Object.assign(new Error('preso'), { code: 'EPERM' })

/**
 * As `vezes` primeiras tentativas de tirar `dir` falham (rename e remoção no lugar), como um arquivo preso no Windows.
 * `aoFalhar` roda no meio da falha. Devolve quantas tentativas houve.
 */
function prender(t: TestContext, dir: string, vezes = Number.POSITIVE_INFINITY, aoFalhar = () => {}) {
  let tentativas = 0
  trocarFs(t, 'renameSync', original => (de: string, para: string) => {
    if (de === dir && ++tentativas <= vezes) throw preso()
    return original(de, para)
  })
  trocarFs(t, 'rmSync', original => (alvo: string, opcoes: object) => {
    if (alvo !== dir || tentativas > vezes) return original(alvo, opcoes)
    aoFalhar()
    throw preso()
  })
  return () => tentativas
}

test('pool de agentes: leitura que falha uma vez depois de publicar a reserva nunca dá ok sem reserva', async t => {
  const p = paths(tmp())
  const trava = join(p.vagas, '.maquina', 'info.json')
  let publicada = false
  trocarFs(t, 'renameSync', original => (de: string, para: string) => {
    original(de, para)
    if (para.endsWith('a.lock1')) publicada = true
  })
  trocarFs(t, 'readFileSync', original => (arquivo: string, opcoes: BufferEncoding) => {
    if (publicada && arquivo === trava) {
      publicada = false
      throw preso()
    }
    return original(arquivo, opcoes)
  })
  const r = await pegar(p, cfg([conta('a')]), 'a', 'ctx_1')
  assert.deepEqual([r, readdirSync(p.vagas).filter(n => /\.lock\d+$/.test(n))], ['cheio', []])
})

/** O que uma remoção pela metade deixa: a pasta da reserva sem o `dispatch`, ou com um que não dá o dono. */
function reserva(p: ReturnType<typeof paths>, s: number, dispatch?: 'vazio' | 'ilegível') {
  const dir = join(p.vagas, 'a.lock1')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'desde'), '1')
  // Pasta no lugar do arquivo: a leitura falha e o arquivo existe.
  if (dispatch === 'ilegível') mkdirSync(join(dir, 'dispatch'))
  if (dispatch === 'vazio') writeFileSync(join(dir, 'dispatch'), '')
  envelhecer(dir, s)
  return dir
}

const uma = cfg([conta('a', { vagas: 1 })])

test('pool de agentes: reserva velha sem dispatch não ocupa vaga e é removida', async () => {
  const p = paths(tmp())
  reserva(p, 60)
  assert.equal(await pegar(p, uma, 'a', 'ctx_1'), 'ok')

  const q = paths(tmp())
  const dir = reserva(q, 60)
  assert.equal(await recuperar(q, async () => false), 1)
  assert.equal(existsSync(dir), false)
})

test('pool de agentes: reserva sem dispatch recém-mexida, ou com dispatch que não dá o dono, fica', async () => {
  for (const [s, dispatch] of [
    [0, undefined],
    [60, 'vazio'],
    [60, 'ilegível'],
  ] as const) {
    const p = paths(tmp())
    const dir = reserva(p, s, dispatch)
    assert.equal(await pegar(p, uma, 'a', 'ctx_1'), 'cheio', `${s} ${dispatch}`)
    assert.equal(await recuperar(p, async () => false), 0)
    assert.equal(existsSync(dir), true)
  }
})

const semLimite = cfg([conta('a', { vagas: 0 })])
const donoDe = (p: ReturnType<typeof paths>, vaga: string) => readFileSync(join(p.vagas, vaga, 'dispatch'), 'utf8')

test('conta sem limite: sobra sem dispatch que não sai não segura o índice seguinte', async t => {
  const p = paths(tmp())
  prender(t, reserva(p, 60))
  assert.equal(await pegar(p, semLimite, 'a', 'ctx_1'), 'ok')
  assert.equal(donoDe(p, 'a.lock2'), 'ctx_1')
})

test('conta sem limite: reserva vencida que não sai não segura o índice seguinte', async t => {
  const p = paths(tmp())
  const dir = reserva(p, 60)
  writeFileSync(join(dir, 'dispatch'), 'res-x')
  prender(t, dir)
  assert.equal(await pegar(p, semLimite, 'a', 'ctx_1'), 'ok')
  assert.equal(donoDe(p, 'a.lock2'), 'ctx_1')
})

test('conta sem limite: sobra que completa 5 s entre as duas leituras não segura o índice seguinte', async t => {
  const p = paths(tmp())
  const dir = reserva(p, 0)
  // A vencida de outra conta é removida entre os dois filtros: é aí que a sobra envelhece.
  const gatilho = join(p.vagas, 'b.lock1')
  assert.ok(publicarArquivos(gatilho, { dispatch: 'res-y', desde: '1' }))
  prender(t, gatilho, Number.POSITIVE_INFINITY, () => envelhecer(dir, 60))
  assert.equal(await pegar(p, semLimite, 'a', 'ctx_1'), 'ok')
  assert.equal(donoDe(p, 'a.lock2'), 'ctx_1')
})

for (const [nome, config] of [
  ['conta com vagas 1', uma],
  ['conta sem limite com teto 1', cfg([conta('a', { vagas: 0 })], { teto: 1 })],
] as const) {
  test(`${nome}: sobra presa não toma a vaga, e o limite continua valendo`, async t => {
    const p = paths(tmp())
    prender(t, reserva(p, 60))
    assert.equal(await pegar(p, config, 'a', 'ctx_1'), 'ok')
    assert.equal(donoDe(p, 'a.lock2'), 'ctx_1')
    assert.equal(await pegar(p, config, 'a', 'ctx_2'), 'cheio')
  })
}

for (const [nome, config] of [
  ['conta com vagas 2', cfg([conta('a', { vagas: 2 })])],
  ['conta sem limite com teto 2', cfg([conta('a', { vagas: 0 })], { teto: 2 })],
] as const) {
  test(`${nome}: a gravação da reserva que falha uma vez tenta o índice seguinte`, async t => {
    const p = paths(tmp())
    let falhas = 0
    trocarFs(t, 'renameSync', original => (de: string, para: string) => {
      if (para === join(p.vagas, 'a.lock1') && !falhas++) throw preso()
      return original(de, para)
    })
    assert.equal(await pegar(p, config, 'a', 'ctx_1'), 'ok')
    assert.equal(donoDe(p, 'a.lock2'), 'ctx_1')
  })
}

test('sem sobra: cheia dá cheio, e o buraco no índice 1 é o usado', async () => {
  const p = paths(tmp())
  const duas = cfg([conta('a', { vagas: 2 })])
  assert.equal(await pegar(p, duas, 'a', 'ctx_1'), 'ok')
  assert.equal(await pegar(p, duas, 'a', 'ctx_2'), 'ok')
  assert.equal(await pegar(p, duas, 'a', 'ctx_3'), 'cheio')
  await soltar(p, 'ctx_1')
  assert.equal(await pegar(p, duas, 'a', 'ctx_3'), 'ok')
  assert.equal(donoDe(p, 'a.lock1'), 'ctx_3')
})

test('fila, limite 1: a devolução que falha uma vez é tentada de novo, sem esperar por si', async t => {
  const p = paths(tmp())
  const tentativas = prender(t, join(p.fila, 'global', '1'), 1)
  let leituras = 0
  // O modo muda (devolve a vaga global) e volta.
  const code = await naFila(p, { lerConfig: () => (++leituras === 2 ? { ...fila, modo: 'projeto' } : fila) })
  assert.equal(code, 0)
  assert.ok(tentativas() >= 2)
  assert.deepEqual([...pastas(join(p.fila, 'global')), ...pastas(join(p.fila, '_teto'))], [])
})

/** Roda na fila com relógio virtual, perdendo a trava da decisão entre conferir e publicar a vaga de número `alvo`. */
function perdendo(p: ReturnType<typeof paths>, alvo: number) {
  const trava = join(p.fila, '.decisao')
  let agora = 0
  let publicacoes = 0
  return naFila(p, {
    agora: () => {
      if (existsSync(trava) && ++publicacoes === alvo) tomar(trava)
      return agora
    },
    dormir: async ms => {
      agora += ms
      if (lerInfo(trava)?.marca === 'outro') retirar(trava)
    },
  })
}

for (const [nome, pasta, alvo] of [
  ['fila', 'global', 1],
  ['teto', '_teto', 2],
] as const) {
  test(`${nome}, limite 1: o desfazer que falha uma vez é tentado de novo`, async t => {
    const p = paths(tmp())
    const tentativas = prender(t, join(p.fila, pasta, '1'), 1)
    assert.equal(await perdendo(p, alvo), 0)
    assert.ok(tentativas() >= 2)
    assert.deepEqual([...pastas(join(p.fila, 'global')), ...pastas(join(p.fila, '_teto'))], [])
  })

  test(`${nome}, limite 1: remoção que sempre falha acaba na espera, tentando até lá`, async t => {
    const p = paths(tmp())
    const tentativas = prender(t, join(p.fila, pasta, '1'))
    assert.equal(await perdendo(p, alvo), 75)
    assert.ok(tentativas() > 5, `tentativas: ${tentativas()}`)
  })
}

test('saída: a devolução que falha no fim é tentada mais uma vez', async t => {
  const p = paths(tmp())
  const tentativas = prender(t, join(p.fila, 'global', '1'), 1)
  assert.equal(await naFila(p), 0)
  assert.equal(tentativas(), 2)
  assert.deepEqual(pastas(join(p.fila, 'global')), [])
})

test('devolução que falha sempre, com folga no limite, não impede tomar outra vaga', async t => {
  const p = paths(tmp())
  const tentativas = prender(t, join(p.fila, 'global', '1'))
  let leituras = 0
  // O modo muda de global para projeto (2 por projeto: a sobra conta, mas cabe mais uma) e fica.
  const code = await naFila(p, {
    lerConfig: () => (++leituras === 1 ? fila : { ...fila, modo: 'projeto', vagasPorProjeto: 2 }),
  })
  assert.equal(code, 0)
  assert.ok(tentativas() >= 2)
})

// No Windows o rename não cai sobre pasta vazia: o índice não é retomado.
test('índice retomado depois de devolução pela metade não é apagado pela nova tentativa', {
  skip: process.platform === 'win32',
}, async t => {
  const p = paths(tmp())
  const dir = join(p.fila, 'global', '1')
  // A remoção falha depois de apagar o info.json (até 2 vezes): a pasta fica vazia e o rename da publicação cai sobre ela.
  prender(t, dir, 2, () => fs.rmSync(join(dir, 'info.json'), { force: true }))
  let leituras = 0
  const code = await naFila(p, {
    comando: [process.execPath, '-e', `process.exit(require('fs').existsSync(${JSON.stringify(join(dir, 'info.json'))}) ? 0 : 1)`],
    lerConfig: () => ({ ...fila, vagas: 2, modo: ++leituras === 2 ? 'projeto' : 'global' }),
  })
  assert.equal(code, 0, 'o teste roda com a vaga retomada em disco')
})

test('devolução pela metade com o índice já de outro: a nova tentativa não apaga a vaga dele', async t => {
  const p = paths(tmp())
  const dir = join(p.fila, 'global', '1')
  // Na primeira falha a vaga já é de outro processo vivo.
  prender(t, dir, 1, () => writeFileSync(join(dir, 'info.json'), JSON.stringify({ ...lerInfo(dir), pid: process.ppid })))
  assert.equal(await naFila(p), 0)
  assert.equal(lerInfo(dir)?.pid, process.ppid)
})

/** A primeira tentativa de tirar `dir` falha e a leitura seguinte do `info.json`, uma vez, também. */
function prenderEFalharLeitura(t: TestContext, dir: string, aoFalhar = () => {}) {
  let falharLeitura = false
  prender(t, dir, 1, () => {
    aoFalhar()
    falharLeitura = true
  })
  trocarFs(t, 'readFileSync', original => (arquivo: string, opcoes: BufferEncoding) => {
    if (falharLeitura && arquivo === join(dir, 'info.json')) {
      falharLeitura = false
      throw preso()
    }
    return original(arquivo, opcoes)
  })
}

test('índice já de outro e leitura que falha uma vez: a vaga dele não é apagada', async t => {
  const p = paths(tmp())
  const dir = join(p.fila, 'global', '1')
  prenderEFalharLeitura(t, dir, () => writeFileSync(join(dir, 'info.json'), JSON.stringify({ ...lerInfo(dir), pid: process.ppid })))
  assert.equal(await naFila(p), 0)
  assert.equal(lerInfo(dir)?.pid, process.ppid)
})

test('presa própria ilegível por um instante continua presa e sai na volta seguinte', async t => {
  const p = paths(tmp())
  prenderEFalharLeitura(t, join(p.fila, 'global', '1'))
  let leituras = 0
  // O modo muda (devolve a vaga global) e volta. Sem `aquecer`, que também lê o info.json e gastaria a falha.
  const code = await naFila(p, {
    aquecer: async () => {},
    lerConfig: () => (++leituras === 2 ? { ...fila, modo: 'projeto' } : fila),
  })
  assert.equal(code, 0)
  assert.deepEqual(pastas(join(p.fila, 'global')), [])
})
