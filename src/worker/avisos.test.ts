import assert from 'node:assert/strict'
import { test } from 'node:test'
import { estadoExemplo } from '../panel/fixtures.ts'
import type { Alerta, Cota, Estado } from '../protocol.ts'
import { type Aviso, avisosDoEstado, criarAvisos } from './avisos.ts'

const SEM_ALERTA = { curta: 10, longa: 10, medida_ha_min: 1, limites: [], alerta_curta: false, alerta_longa: false, estado: 'ok' } as Cota
const conta = (nome: string, cota: Partial<Cota> = {}, ativo = true) => ({
  ...estadoExemplo.pool.contas[0],
  nome,
  ativo,
  cota: { ...SEM_ALERTA, ...cota },
})
const estado = (alertas: Alerta[] = [], contas = [conta('main')]): Estado => ({
  ...estadoExemplo,
  alertas,
  pool: { ...estadoExemplo.pool, contas },
})
const parado: Alerta = { codigo: 'teste_parado', nivel: 'aviso', params: { pid: 99, onde: 'wt-dois' } }
const semSaida: Alerta = { codigo: 'teste_sem_saida', nivel: 'aviso', params: { pid: 48211, onde: 'marco1-08', min: 15 } }
const semLogin: Alerta = {
  codigo: 'sem_login',
  nivel: 'erro',
  params: { conta: 'team' },
  acao: 'CLAUDE_CONFIG_DIR=~/.claude-team claude auth login',
}

test('traduz os quatro tipos de aviso no idioma do painel, com os dados do alerta', () => {
  const e = estado([parado, semSaida, semLogin], [conta('agy', { longa: 85, alerta_longa: true })])
  const pt = avisosDoEstado(e, 'pt-BR')
  assert.deepEqual(
    pt.map(a => a.titulo),
    ['Teste parado', 'Teste sem saída há 15 min', 'team perdeu o login', 'agy passou de 80% na semana'],
  )
  assert.equal(pt[1].corpo, 'pid 48211 em marco1-08. Confira se travou.')
  assert.match(pt[2].corpo, /O pool parou de usar a conta\. Para resolver: CLAUDE_CONFIG_DIR=~\/\.claude-team claude auth login$/)
  assert.equal(pt[3].corpo, '85% usado. O pool só a usa se não houver outra.')
  const en = avisosDoEstado(e, 'en-US')
  assert.equal(en[1].titulo, 'Test with no output for 15 min')
  assert.equal(en[2].titulo, 'team lost its sign-in')
  assert.equal(en[3].titulo, 'agy is over 80% for the week')
})

test('cota: só conta ativa, uma janela por aviso e cada uma com a sua chave', () => {
  const e = estado([], [conta('a', { curta: 90, alerta_curta: true }), conta('b', { longa: 90, alerta_longa: true }, false)])
  const a = avisosDoEstado(e, 'en')
  assert.deepEqual(
    a.map(x => x.chave),
    ['alerta_curta:a'],
  )
  assert.equal(a[0].titulo, 'a is over 80% in the 5 h window')
  assert.equal(a[0].corpo, '90% used. The pool only uses it when no other account is available.')
})

test('cota: o corpo traz o reset da janela quando a medida o tem', () => {
  const reset = new Date(2026, 11, 18, 20, 0).getTime()
  const e = estado([], [conta('a', { longa: 85, alerta_longa: true, reset_longa_ts: reset })])
  const esperado = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(reset)
  assert.equal(avisosDoEstado(e, 'pt-BR')[0].corpo, `85% usado; reset ${esperado}. O pool só a usa se não houver outra.`)
})

test('sem alerta nem cota alta não há aviso; erro de medida e Orca fora do ar ficam só no painel', () => {
  const e = estado([
    { codigo: 'erro_medida', nivel: 'aviso', params: { conta: 'x' } },
    { codigo: 'orca_indisponivel', nivel: 'aviso' },
    { codigo: 'config_ilegivel', nivel: 'erro' },
  ])
  assert.deepEqual(avisosDoEstado(e, 'en'), [])
})

function criar(ligado = true) {
  const vistos: Aviso[] = []
  const estadoDoInterruptor = { ligado }
  const verificar = criarAvisos({
    mostrar: a => void vistos.push(a),
    ligado: () => estadoDoInterruptor.ligado,
    idioma: () => 'pt-BR',
  })
  return { vistos, verificar, interruptor: estadoDoInterruptor }
}

test('primeira verificação após ativar anota o que já estava de pé sem notificar; só transições seguintes disparam', async () => {
  const { vistos, verificar } = criar()
  await verificar(estado([parado]))
  assert.equal(vistos.length, 0)
  await verificar(estado([parado]))
  assert.equal(vistos.length, 0)
  await verificar(estado([parado, semLogin]))
  assert.deepEqual(
    vistos.map(a => a.chave),
    ['sem_login:team'],
  )
  await verificar(estado([semLogin]))
  await verificar(estado([parado, semLogin]))
  assert.deepEqual(
    vistos.map(a => a.chave),
    ['sem_login:team', 'teste_parado:99'],
  )
})

test('avisa uma vez por ocorrência: ciclos seguintes com a mesma condição não repetem', async () => {
  const { vistos, verificar } = criar()
  await verificar(estado())
  const e = estado([parado])
  await verificar(e)
  await verificar(e)
  await verificar(estado([{ ...semSaida }, parado]))
  await verificar(estado([{ ...semSaida, params: { ...semSaida.params, min: 16 } }, parado]))
  assert.deepEqual(
    vistos.map(a => a.chave),
    ['teste_parado:99', 'teste_sem_saida:48211'],
  )
})

test('condição que some e reaparece avisa de novo', async () => {
  const { vistos, verificar } = criar()
  await verificar(estado())
  await verificar(estado([parado]))
  await verificar(estado([]))
  await verificar(estado([parado]))
  assert.equal(vistos.length, 2)
})

test('mais de um teste parado: cada pid tem o seu aviso', async () => {
  const { vistos, verificar } = criar()
  await verificar(estado())
  await verificar(estado([parado, { ...parado, params: { pid: 100, onde: 'wt-tres' } }]))
  assert.equal(vistos.length, 2)
})

test('interruptor desligado não notifica; ligar depois não avisa o que já estava de pé, só o que for novo', async () => {
  const { vistos, verificar, interruptor } = criar(false)
  await verificar(estado())
  await verificar(estado([parado]))
  assert.equal(vistos.length, 0)
  interruptor.ligado = true
  await verificar(estado([parado]))
  assert.equal(vistos.length, 0)
  await verificar(estado([parado, semLogin]))
  assert.deepEqual(
    vistos.map(a => a.chave),
    ['sem_login:team'],
  )
})

test('falha ao mostrar uma notificação não derruba a verificação nem repete o aviso', async () => {
  const vistos: string[] = []
  const logs: string[] = []
  let falhar = true
  const verificar = criarAvisos({
    erro: m => void logs.push(m),
    mostrar: a => {
      if (falhar) throw new Error('sem permissão')
      vistos.push(a.chave)
    },
    ligado: () => true,
    idioma: () => 'en',
  })
  await verificar(estado())
  await verificar(estado([parado, semLogin]))
  assert.deepEqual(logs, ['notificação teste_parado:99: sem permissão', 'notificação sem_login:team: sem permissão'])
  falhar = false
  await verificar(estado([parado, semLogin]))
  assert.deepEqual(vistos, [])
})
