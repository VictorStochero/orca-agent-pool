// Como as travas entre processos falham: decisão da fila, gravação da config e reserva de agentes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { atualizarConfig, carregar } from '../src/core/config.ts'
import { aplicar } from '../src/core/config-chaves.ts'
import { type OpcoesRodar, rodarNaFila } from '../src/core/fila/rodar.ts'
import { paths } from '../src/core/paths.ts'
import { pegar } from '../src/core/pool/vagas.ts'
import type { ConfigFila } from '../src/core/tipos.ts'
import {
  adquirir,
  comTrava,
  emUso,
  esperar,
  lerInfo,
  pastas,
  publicar,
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

test('vários processos recuperando a mesma trava velha: um de cada vez', async () => {
  const dir = join(tmp(), 'lock')
  const log = join(tmp(), 'log')
  writeFileSync(log, '')
  alheia(dir, 40)
  const modulo = pathToFileURL(join(import.meta.dirname, '../src/core/trava.ts')).href
  const filho = `const { comTrava, esperar } = await import(${JSON.stringify(modulo)})
const { appendFileSync } = await import('node:fs')
const marcar = s => appendFileSync(${JSON.stringify(log)}, s)
await comTrava(${JSON.stringify(dir)}, 20000, async () => { marcar('in\\n'); await esperar(150); marcar('out\\n') }, 30000)`
  const args = ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', filho]
  const subir = () => new Promise(res => spawn(process.execPath, args, { stdio: 'inherit' }).on('close', res))
  assert.deepEqual(await Promise.all(Array.from({ length: 6 }, subir)), [0, 0, 0, 0, 0, 0])
  assert.equal(readFileSync(log, 'utf8'), 'in\nout\n'.repeat(6))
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
