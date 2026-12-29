import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acompanharSaida } from '../src/core/fila/saida.ts'

const alimentar = (...partes: (string | Buffer)[]) => {
  const a = acompanharSaida(() => 1000)
  for (const p of partes) a.receber('out', Buffer.from(p))
  return a.estado()
}

test('sem saída não há estado', () => {
  assert.equal(acompanharSaida(() => 1).estado(), null)
})

test('PHPUnit/paratest: feitos, total e pct do fim da linha', () => {
  const s = alimentar(
    '..........                                                        10 / 120 (  8%)\n',
    '...                 63 / 120 ( 52%)\n',
  )
  assert.deepEqual(s, {
    ts: 1000,
    linha: '...                 63 / 120 ( 52%)',
    linhas: 2,
    pct: 52,
    feitos: 63,
    total: 120,
    passou: 13,
    falhou: 0,
  })
})

test('pytest: só o pct', () => {
  const s = alimentar('tests/test_a.py ....                                   [ 45%]\n')
  assert.equal(s?.pct, 45)
  assert.equal(s?.feitos, null)
  assert.equal(s?.total, null)
})

test('Pest/Collision e jest: cada marca por teste no começo da linha soma 1 em feitos', () => {
  const s = alimentar('  ✓ it works\n  ⨯ it fails\n  × outro\n  ✔ ok\n  ✗ ruim\n  ✕ ruim2\n  texto ✓ no meio\n')
  assert.equal(s?.feitos, 6)
  assert.equal(s?.total, null)
  assert.equal(s?.pct, null)
  assert.equal(s?.linhas, 7)
})

test('marcas deixam de contar depois que um total foi visto', () => {
  const s = alimentar('  5 / 10 ( 50%)\n  ✓ it works\n')
  assert.deepEqual([s?.feitos, s?.total, s?.pct], [5, 10, 50])
})

test('remove ANSI da última linha e apara', () => {
  assert.equal(alimentar('\u001b[32m  ✓ it works\u001b[0m  \n')?.linha, '✓ it works')
})

test('chunk que parte um ✓ ao meio não corrompe', () => {
  const b = Buffer.from('  ✓ it works\n')
  const corte = b.indexOf(0xe2) + 1
  const s = alimentar(b.subarray(0, corte), b.subarray(corte))
  assert.deepEqual([s?.feitos, s?.linhas, s?.linha], [1, 1, '✓ it works'])
})

test('\\r sozinho quebra linha e a linha incompleta espera o próximo chunk', () => {
  const s = alimentar('a\rb\rparc', 'ial\n')
  assert.deepEqual([s?.linhas, s?.linha], [3, 'parcial'])
})

test('\\r\\n conta uma linha só', () => {
  assert.equal(alimentar('a\r\nb\r\n')?.linhas, 2)
})

test('corta a linha em 200 caracteres', () => {
  assert.equal(alimentar(`${'x'.repeat(500)}\n`)?.linha?.length, 200)
})

test('ts acompanha qualquer chunk, inclusive stderr e sem linha completa', () => {
  let t = 10
  const a = acompanharSaida(() => t)
  a.receber('out', Buffer.from('a\n'))
  t = 20
  a.receber('err', Buffer.from('sem quebra'))
  const s = a.estado()
  assert.deepEqual([s?.ts, s?.linhas, s?.linha], [20, 1, 'a'])
})

test('compacto do PHPUnit/Pest: os símbolos de progresso de uma linha somam em feitos', () => {
  const s = alimentar('....⨯..S.\n')
  assert.deepEqual([s?.feitos, s?.total, s?.pct, s?.linhas], [9, null, null, 1])
})

test('compacto em pedaços e sem quebra: conta a linha ainda não terminada, sem contar duas vezes', () => {
  const a = acompanharSaida(() => 1)
  a.receber('out', Buffer.from('...'))
  assert.equal(a.estado()?.feitos, 3)
  a.receber('out', Buffer.from('..⨯.'))
  assert.equal(a.estado()?.feitos, 7)
  a.receber('out', Buffer.from('\n'))
  assert.deepEqual([a.estado()?.feitos, a.estado()?.linhas], [7, 1])
  a.receber('out', Buffer.from('..\n'))
  assert.equal(a.estado()?.feitos, 9)
})

test('compacto: a última linha junta os pontos das linhas seguidas e do pendente, sem o corte de 200; texto recomeça', () => {
  const a = acompanharSaida(() => 1)
  a.receber('out', Buffer.from(`Running\n  ${'.'.repeat(150)}\n  \n  ..F${'.'.repeat(150)}\n  ..`))
  assert.equal(a.estado()?.linha, `${'.'.repeat(152)}F${'.'.repeat(152)}`)
  a.receber('out', Buffer.from('\nTests: 304 passed\n'))
  assert.equal(a.estado()?.linha, 'Tests: 304 passed')
})

test('compacto: a última linha guarda só os 2000 pontos do fim, e a contagem segue inteira', () => {
  const fechadas = acompanharSaida(() => 1)
  fechadas.receber('out', Buffer.from(`${'.'.repeat(150)}\n`.repeat(120)))
  fechadas.receber('out', Buffer.from('F\n'))
  const pendente = acompanharSaida(() => 1)
  pendente.receber('out', Buffer.from(`${'.'.repeat(18_000)}F`))
  for (const a of [fechadas, pendente]) {
    const s = a.estado()
    assert.equal(s?.linha, `${'.'.repeat(1999)}F`)
    assert.deepEqual([s?.feitos, s?.passou, s?.falhou], [18_001, 18_000, 1])
  }
})

test('PHPUnit padrão e pytest: os pontos pendentes não trocam a última linha com o contador', () => {
  assert.equal(alimentar('....  4 / 10 ( 40%)\n', '..')?.linha, '....  4 / 10 ( 40%)')
  assert.equal(alimentar('........ [ 45%]\n', '....')?.linha, '........ [ 45%]')
})

test('compacto misturado com o PHPUnit padrão: o total vence', () => {
  const s = alimentar('....\n', '.....  63 / 120 ( 52%)\n', '..\n')
  assert.deepEqual([s?.feitos, s?.total, s?.pct], [63, 120, 52])
})

test('linha comum com ponto final não conta como símbolo', () => {
  assert.equal(alimentar('Done.\n', 'Tests: 3, Assertions: 3.\n')?.feitos, null)
})

test('pendente que não é só símbolos não conta', () => {
  assert.equal(alimentar('Running tests...')?.feitos, null)
})

const contagem = (...partes: string[]) => {
  const s = alimentar(...partes)
  return [s?.passou, s?.falhou, s?.feitos, s?.total]
}

test('marcas mistas: ✓ e ✔ passaram, ⨯ × ✕ ✗ falharam', () => {
  assert.deepEqual(contagem('  ✓ a\n  ✔ b\n  ⨯ c\n  × d\n  ✕ e\n  ✗ f\n'), [2, 4, 6, null])
})

const formas = (l: string) => [`${l}\n`, `    ${l}\n`, `\u001b[31m${l}\u001b[0m\n`]

for (const l of ['EOF', 'E)', 'FALHA x', 'Error: x', 'Fila: 2 à espera', '... mais 3', '.env']) {
  for (const forma of formas(l)) {
    test(`texto que começa com letra ou ponto não é marca: ${JSON.stringify(forma)}`, () => {
      assert.deepEqual(contagem(forma), [null, null, null, null])
    })
  }
}

test('linha só de símbolos continua contando: E, F e ... sozinhos', () => {
  for (const [l, esperado] of [
    ['E', [0, 1, 1, null]],
    ['F', [0, 1, 1, null]],
    ['...', [3, 0, 3, null]],
  ] as const) {
    for (const forma of formas(l)) assert.deepEqual(contagem(forma), esperado, JSON.stringify(forma))
  }
  assert.deepEqual(contagem('....\n', 'F\n'), [4, 1, 5, null])
})

test('suíte que escreve "ok", com heredoc na saída, fica sem número', () => {
  assert.deepEqual(contagem('ok um caso: cat <<EOF\nssh h\nEOF\nok outro\n'), [null, null, null, null])
})

test('EOF partido no chunk fica sem número depois que a linha fecha', () => {
  assert.deepEqual(contagem('EO', 'F\n'), [null, null, null, null])
})

test('seção de falhas do pytest não soma ao progresso', () => {
  const saida = 'tests/test_a.py .F   [100%]\nE   assert 1 == 2\nFAILED tests/test_a.py::b\n'
  assert.deepEqual(contagem(saida), [null, null, null, null])
})

test('seção de falhas do jest não soma ao progresso', () => {
  assert.deepEqual(contagem('  ✓ a\n  ✕ b\nFAIL src/a.test.js\nExpected: 1\n'), [1, 1, 2, null])
})

test('seção de falhas do vitest não soma ao progresso', () => {
  assert.deepEqual(contagem(' ✓ a\n × b\n FAIL  src/a.test.ts > b\nError: x\n'), [1, 1, 2, null])
})

test('seção de falhas do PHPUnit não soma ao progresso', () => {
  assert.deepEqual(contagem('.F  2 / 2 (100%)\nFailed asserting that false is true.\nFAILURES!\n'), [1, 1, 2, 2])
})

test('compacto ..F..E.s em pedaços: passou 5, falhou 2, s não conta em nenhum', () => {
  const a = acompanharSaida(() => 1)
  a.receber('out', Buffer.from('..F'))
  assert.deepEqual([a.estado()?.passou, a.estado()?.falhou], [2, 1])
  a.receber('out', Buffer.from('..E.s'))
  assert.deepEqual([a.estado()?.passou, a.estado()?.falhou, a.estado()?.feitos], [5, 2, 8])
  a.receber('out', Buffer.from('\n'))
  assert.deepEqual([a.estado()?.passou, a.estado()?.falhou, a.estado()?.feitos], [5, 2, 8])
})

test('PHPUnit padrão ..F.  4 / 10 ( 40%): passou 3, falhou 1, total 10', () => {
  assert.deepEqual(contagem('..F.  4 / 10 ( 40%)\n'), [3, 1, 4, 10])
})

test('sem símbolos nem marcas (pytest ou nada) passou e falhou ficam null', () => {
  assert.deepEqual(contagem('tests/test_a.py ....   [ 45%]\n'), [null, null, null, null])
})

test('só pulados: contou algo, então passou 0 e falhou 0', () => {
  assert.deepEqual(contagem('ss\n'), [0, 0, 2, null])
})

test('total da listagem: % = feitos ÷ total, travada em 99; sem saída ainda dá 0% (0/N) com ts 0', () => {
  const a = acompanharSaida(() => 5)
  a.definirTotal(4)
  assert.deepEqual(a.estado(), { ts: 0, linha: null, linhas: 0, pct: 0, feitos: 0, total: 4, passou: null, falhou: null })
  a.receber('out', Buffer.from('  ✓ a\n  ⨯ b\n'))
  assert.deepEqual([a.estado()?.pct, a.estado()?.feitos, a.estado()?.total, a.estado()?.passou, a.estado()?.falhou], [50, 2, 4, 1, 1])
  a.receber('out', Buffer.from('  ✓ c\n  ✓ d\n  ✓ e\n'))
  assert.deepEqual([a.estado()?.pct, a.estado()?.feitos], [99, 5]) // passa do total listado: trava em 99
})

test('o total impresso pelo PHPUnit tem precedência sobre o listado', () => {
  const a = acompanharSaida(() => 1)
  a.definirTotal(500)
  a.receber('out', Buffer.from('..  4 / 10 ( 40%)\n'))
  assert.deepEqual([a.estado()?.total, a.estado()?.pct, a.estado()?.feitos], [10, 40, 4])
})

test('pytest com pct impresso não é sobrescrito pelo total listado', () => {
  const a = acompanharSaida(() => 1)
  a.definirTotal(100)
  a.receber('out', Buffer.from('x.py ..  [ 45%]\n'))
  assert.equal(a.estado()?.pct, 45)
})

test('--teamcity: testFinished conta feito; testFailed e testIgnored saem de passou', () => {
  const a = acompanharSaida(() => 1000)
  a.definirTotal(10)
  const msgs = [
    "##teamcity[testSuiteStarted name='S' flowId='1']",
    "##teamcity[testStarted name='a' flowId='1']",
    "##teamcity[testFinished name='a' duration='3' flowId='1']",
    "##teamcity[testStarted name='b' flowId='1']",
    "##teamcity[testFailed name='b' message='x' flowId='1']",
    "##teamcity[testFinished name='b' duration='3' flowId='1']",
    "##teamcity[testStarted name='c' flowId='1']",
    "##teamcity[testIgnored name='c' message='skip' flowId='1']",
    "##teamcity[testFinished name='c' duration='0' flowId='1']",
    "##teamcity[testSuiteFinished name='S' flowId='1']",
  ]
  a.receber('out', Buffer.from(`${msgs.join('\n')}\n`))
  const s = a.estado()
  assert.deepEqual([s?.feitos, s?.total, s?.pct, s?.passou, s?.falhou], [3, 10, 30, 1, 1])
})
