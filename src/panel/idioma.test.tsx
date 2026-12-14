// Painel alimentado pelo estado montado pelo worker de verdade (não por fixture escrita à mão).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, mockHost, mount, type TestPanel, test } from 'orca/testing'
import { cfg, conta } from '../../test/helpers/pool.ts'
import { paths } from '../core/paths.ts'
import type { Medida } from '../core/tipos.ts'
import type { Estado } from '../protocol'
import { AMBIENTE_VAZIO, montarEstado } from '../worker/estado.ts'
import { criarRequisitos } from '../worker/requisitos.ts'
import * as panel from './panel'
import { abrir, celula, lista, semZwsp, tem } from './tabela-teste'
import { textosPara } from './textos'

let view: TestPanel | undefined
afterEach(() => view?.unmount())

const AGORA = 1_800_000_000_000
const medida = (c: string, extra: Partial<Medida>): Medida => ({
  conta: c,
  curta: null,
  longa: null,
  resetLongaTs: null,
  estado: 'sem_medida',
  medidaTs: AGORA,
  ...extra,
})

async function estadoReal(
  opcoes: {
    contas?: ReturnType<typeof conta>[]
    medidas?: Medida[]
    parado?: boolean
    testes?: boolean
    orca?: Estado['saude']['orca']
    limparBancos?: boolean
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'painel-real-'))
  try {
    const p = paths(home)
    const config = cfg(opcoes.contas ?? [conta('alfa'), conta('beta')])
    config.fila.limparBancos = opcoes.limparBancos
    if (opcoes.parado) {
      const dir = join(p.fila, 'x', '1')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'info.json'), JSON.stringify({ pid: 2147483000, inicio: 1, projeto: 'wt' }))
    }
    return await montarEstado(
      p,
      config,
      null,
      { ...AMBIENTE_VAZIO, medidas: opcoes.medidas ?? [], orca: opcoes.orca ?? { rodando: false, versao: null } },
      AGORA,
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
const hostCom = (estado: Estado, extra: Record<string, () => unknown> = {}) =>
  mockHost({
    requests: {
      'estado.ler': () => estado,
      'hooks.estado': () => [],
      'requisitos.ler': () => ({ ok: true, itens: [] }),
      ...extra,
    } as never,
  })

test('en: alertas do worker real (sem login, erro de medida, Orca fora, teste parado) saem em inglês', async () => {
  const e = await estadoReal({
    medidas: [medida('alfa', { estado: 'sem_login', acao: 'claude auth login' }), medida('beta', { estado: 'erro' })],
    parado: true,
  })
  view = await mount(panel, { locale: 'en', host: hostCom(e) })
  const bloco = view.find({ type: 'Callout', text: /Attention/ })
  assert.ok(bloco)
  assert.equal(view.find({ type: 'Callout', text: /sem login|parado|indispon|ilegível|medição/ }), null)
  for (const trecho of [/alfa.*not signed in/, /beta/, /Orca unavailable/, /Stopped test/])
    assert.ok(view.find({ type: 'Callout', text: trecho }), String(trecho))
})

test('pt-BR: os mesmos alertas saem em português', async () => {
  const e = await estadoReal({ medidas: [medida('alfa', { estado: 'sem_login' })], parado: true })
  view = await mount(panel, { locale: 'pt-BR', host: hostCom(e) })
  for (const trecho of [/alfa: sem login/, /Orca indisponível/, /Teste parado/])
    assert.ok(view.find({ type: 'Callout', text: trecho }), String(trecho))
})

for (const [locale, alerta, linha, comum] of [
  [
    'pt-BR',
    /agy: sem login, e o Orca parou de medir esta conta\. Confira o login no CLI da conta e depois atualize a cota no Orca \(ou reinicie o Orca\)\./,
    /Problema.*sem login · o Orca parou de medir: confira o login e atualize a cota no Orca/,
    /alfa: sem login(?!,)/,
  ],
  [
    'en',
    /agy: not signed in, and Orca stopped measuring this account\. Check the sign-in in the account's CLI, then refresh usage in Orca \(or restart Orca\)\./,
    /Problem.*not signed in · Orca stopped measuring: check the sign-in, then refresh usage in Orca/,
    /alfa: not signed in(?!,)/,
  ],
] as const) {
  test(`${locale}: conta congelada pelo Orca tem alerta e linha próprios; sem_login comum não muda`, async () => {
    const e = await estadoReal({
      contas: [conta('agy', { agente: 'antigravity' }), conta('alfa')],
      medidas: [
        medida('agy', { estado: 'sem_login', erro: 'orca_congelada', acao: 'agy models' }),
        medida('alfa', { estado: 'sem_login' }),
      ],
    })
    view = await mount(panel, { locale, host: hostCom(e) })
    assert.ok(view.find({ type: 'Callout', text: alerta }))
    assert.ok(view.find({ type: 'Callout', text: comum }))
    assert.ok(view.find({ text: 'agy models' }))
    await abrir(view, 'agy')
    assert.ok(tem(view, lista(locale === 'en' ? 'Pool accounts' : 'Contas do pool'), linha))
  })
}

test('Orca ainda não verificado: rodapé "verificando"/"checking" e sem alerta', async () => {
  const e = await estadoReal({ orca: { rodando: null, versao: null } })
  view = await mount(panel, { locale: 'pt-BR', host: hostCom(e) })
  assert.ok(view.find({ text: /Orca verificando/ }))
  assert.equal(view.find({ text: /fora do ar|Orca indisponível/ }), null)
  view.unmount()
  view = await mount(panel, { locale: 'en', host: hostCom(e) })
  assert.ok(view.find({ text: /Orca checking/ }))
  assert.equal(view.find({ text: /unavailable/ }), null)
})

test('en: requisitos do worker real saem em inglês', async () => {
  const r = await criarRequisitos({
    orca: async a => {
      if (a[0] === '--version') return '1.4.248'
      throw new Error('boom')
    },
    skill: () => ({ estado: 'ausente' }),
    lancador: () => 'ausente',
    hooks: () => [{ agente: 'claude', estado: 'ausente' }],
    arquivos: () => ['~/x'],
    instalar: async () => {},
  }).ler()
  view = await mount(panel, { locale: 'en', host: hostCom(await estadoReal(), { 'requisitos.ler': () => r }) })
  for (const nome of ['Orchestration skill', 'agent-pool skill', 'agent-pool launcher', 'Agent hooks'])
    await view.toggle({ label: `✗ ${nome}` })
  assert.ok(view.find({ text: 'Clicking Install writes to:' }))
  assert.equal(view.find({ text: /não verificado|não instalad|ausente|Obrigatório|grava/ }), null)
  assert.ok(view.find({ text: /not verified/i }))
  assert.ok(view.find({ text: /not installed/i }))
})

test('en: erro do worker com código vira texto do idioma, sem a frase do worker', async () => {
  const e = await estadoReal()
  view = await mount(panel, {
    locale: 'en',
    host: hostCom(e, {
      'hooks.estado': () => [{ agente: 'claude', estado: 'ausente' }],
      'hooks.reinstalar': () => {
        throw Object.assign(new Error('x'), { code: 'hooks_falhou' })
      },
    }),
  })
  await view.toggle({ label: 'Settings' })
  await view.select({ label: 'Settings sections' }, 'imposicao')
  await view.press({ type: 'Button', text: 'Install hook' })
  assert.equal(view.find({ text: /^x$/ }), null)
  assert.ok(view.find({ text: /Could not change/ }))
})

test('en: códigos de hook e do orca embutidos na mensagem saem em inglês, sem português', async () => {
  view = await mount(panel, {
    locale: 'en',
    host: hostCom(await estadoReal(), {
      'hooks.estado': () => [{ agente: 'claude', estado: 'ausente' }],
      'hooks.reinstalar': () => {
        throw Object.assign(new Error('/c/settings.json: raiz_invalida; orca_saiu:3'), { code: 'hooks_falhou' })
      },
    }),
  })
  await view.toggle({ label: 'Settings' })
  await view.select({ label: 'Settings sections' }, 'imposicao')
  await view.press({ type: 'Button', text: 'Install hook' })
  assert.ok(view.find({ text: /root is not an object.*orca exited with code 3/ }))
  assert.equal(view.find({ text: /raiz|saiu|inválid/ }), null)
})

test('en: recusa da config e erro de medida saem traduzidos, sem o código cru', async () => {
  const e = await estadoReal({ medidas: [medida('alfa', { estado: 'erro', erro: 'claude_usage_unavailable' })] })
  view = await mount(panel, { locale: 'en', host: hostCom(e) })
  assert.equal(view.find({ text: /claude_usage_unavailable/ }), null)
  assert.ok(view.find({ type: 'Callout', text: /usage unavailable/ }))
})

test('cota acima do limite (81%) mostra o alerta no painel, pela regra do worker', async () => {
  const e = await estadoReal({ medidas: [medida('alfa', { estado: 'ok', curta: 81, longa: 10 })] })
  view = await mount(panel, { locale: 'pt-BR', host: hostCom(e) })
  assert.ok(tem(view, lista('Contas do pool'), /⚠ 81%/))
  assert.equal(tem(view, lista('Contas do pool'), /⚠ 10%/), null)
})

test('fila por banco: Postgres também aparece como banco', async () => {
  const e = await estadoReal()
  e.fila.modo = 'banco'
  e.fila.testes = [
    {
      pid: 1,
      estado: 'execucao',
      recurso: 'postgres 127.0.0.1:5432/app',
      worktree: '/w/a',
      projeto: 'a',
      comando: 'x',
      fila: null,
      desde_ts: 1,
      filho_ts: null,
      saida: null,
    },
  ]
  view = await mount(panel, { locale: 'pt-BR', host: hostCom(e) })
  assert.ok(tem(view, lista('Testes na fila'), /Banco 127\.0\.0\.1:5432\/app/))
})

test('conta detectada pelo Orca só tem "Não utilizar"; a manual também pode ser removida', async () => {
  const e = await estadoReal({ contas: [conta('auto', { origem: 'orca' }), conta('manual')] })
  view = await mount(panel, { locale: 'pt-BR', host: hostCom(e) })
  await view.toggle({ label: 'Configurações' })
  await view.select({ label: 'Assuntos das configurações' }, 'contas')
  await view.select({ label: 'Conta a configurar' }, 'auto')
  assert.ok(view.find({ type: 'Checkbox', label: 'Não utilizar' }))
  assert.equal(view.find({ text: 'Remover do pool' }), null)
  await view.select({ label: 'Conta a configurar' }, 'manual')
  assert.ok(view.find({ text: 'Remover do pool' }))
})

test('fila.limparBancos da config chega ao painel montado pelo worker com a caixa marcada', async () => {
  for (const [ligado, esperado] of [
    [true, true],
    [false, false],
  ]) {
    view = await mount(panel, { locale: 'pt-BR', host: hostCom(await estadoReal({ limparBancos: ligado })) })
    await view.toggle({ label: 'Configurações' })
    await view.select({ label: 'Assuntos das configurações' }, 'fila')
    assert.equal(view.find({ type: 'Checkbox', label: /^Apagar os bancos/ })?.props.checked, esperado)
    view.unmount()
  }
})

test('conta ilimitada (vagas 0) com ocupação aparece como N/∞', async () => {
  const e = await estadoReal({ contas: [conta('livre', { vagas: 0 })] })
  e.pool.contas[0].usadas = 2
  view = await mount(panel, { locale: 'pt-BR', host: hostCom(e) })
  assert.ok(tem(view, lista('Contas do pool'), /2\/∞/))
})

for (const [locale, tabela] of [
  ['pt-BR', 'Contas do pool'],
  ['en', 'Pool accounts'],
] as const) {
  test(`${locale}: detalhes da conta listam um item por limite separado, com o nome na primeira coluna e os valores em 5h e Semanal`, async () => {
    const limites = [
      { nome: 'Gemini Models', curta: 0, longa: 0 },
      { nome: 'Gemini 4 Argon', curta: null, longa: 53 },
    ]
    const e = await estadoReal({
      medidas: [medida('alfa', { estado: 'ok', curta: 0, longa: 0, limites }), medida('beta', { estado: 'ok', curta: 1, longa: 1 })],
    })
    view = await mount(panel, { locale, host: hostCom(e) })
    await abrir(view, 'alfa')
    const semanal = locale === 'en' ? 'Weekly' : 'Semanal'
    // Um item por limite: o nome no rótulo e "5h … · Semanal …" no valor, dentro do bloco de duas colunas.
    const valorDe = (nome: string) => {
      for (let i = 0; i < 30; i++)
        if (view!.find({ testId: `alfa#${i}:rotulo` })?.text === nome) return view!.find({ testId: `alfa#${i}:valor` })?.text
    }
    assert.equal(valorDe('Gemini Models'), `5h 0% · ${semanal} 0%`)
    assert.equal(valorDe('Gemini 4 Argon'), `5h – · ${semanal} 53%`)
    await abrir(view, 'alfa')
    await abrir(view, 'beta')
    assert.equal(tem(view, lista(tabela), /Gemini Models/), null)
  })

  test(`${locale}: detalhe da conta mostra Uso (sem Zera), Reset com RelativeTime, reset nos limites, Mensal e Créditos de reset`, async () => {
    const agora = new Date(2026, 11, 14, 13, 10, 0).getTime()
    const hoje1610 = new Date(2026, 11, 14, 16, 10, 0).getTime()
    const sex2000 = new Date(2026, 11, 18, 20, 0, 0).getTime()
    const ter1512 = new Date(2026, 11, 15, 23, 59, 0).getTime()
    const dia2312 = new Date(2026, 11, 23, 23, 59, 0).getTime()
    const dia0101 = new Date(2027, 0, 1, 0, 0, 0).getTime()
    const e = await estadoReal({
      contas: [conta('claude'), conta('codex'), conta('semreset')],
      medidas: [
        medida('claude', {
          estado: 'ok',
          curta: null,
          longa: 9,
          resetCurtaTs: null,
          resetLongaTs: sex2000,
          limites: [{ nome: 'Fable', curta: null, longa: 0, resetCurtaTs: null, resetLongaTs: sex2000 }],
          creditosReset: { disponiveis: 3, proximoVenceTs: ter1512 },
        }),
        medida('codex', {
          estado: 'ok',
          curta: 0,
          longa: 0,
          resetCurtaTs: hoje1610,
          resetLongaTs: sex2000,
          mensal: { pct: 12, resetTs: dia0101 },
          creditosReset: { disponiveis: 1, proximoVenceTs: dia2312 },
        }),
        medida('semreset', {
          estado: 'ok',
          curta: 10,
          longa: 20,
          resetCurtaTs: null,
          resetLongaTs: null,
        }),
      ],
    })
    e.gerado_em = new Date(agora).toISOString()
    view = await mount(panel, { locale, host: hostCom(e) })
    const detalhe = (contaNome: string, rotulo: string) => {
      for (let i = 0; i < 30; i++)
        if (view!.find({ testId: `${contaNome}#${i}:rotulo` })?.text === rotulo) return view!.find({ testId: `${contaNome}#${i}:valor` })
      return null
    }

    await abrir(view, 'claude')
    assert.equal(tem(view, lista(tabela), /\bZera\b/), null)
    assert.equal(
      semZwsp(detalhe('claude', locale === 'en' ? 'Usage' : 'Uso')?.text ?? ''),
      locale === 'en' ? '5h - · week 9%' : '5h - · semana 9%',
    )
    const resetClaude = detalhe('claude', 'Reset')
    assert.ok(resetClaude)
    assert.match(resetClaude.text, locale === 'en' ? /^week .+ at 20:00 \(/ : /^semana sex\. 18\/12 às 20:00 \(/)
    assert.equal(view.findAll({ type: 'RelativeTime' }).filter(n => n.path.startsWith(`${resetClaude.path}/`)).length, 1)
    assert.match(detalhe('claude', 'Fable')?.text ?? '', locale === 'en' ? /Weekly 0% · reset Fri 20:00/ : /Semanal 0% · reset sex\. 20:00/)
    assert.equal(detalhe('claude', locale === 'en' ? 'Monthly' : 'Mensal'), null)
    assert.match(
      detalhe('claude', locale === 'en' ? 'Reset credits' : 'Créditos de reset')?.text ?? '',
      locale === 'en' ? /^3 available · next expires Tue / : /^3 disponíveis · o próximo vence ter\. 15\/12$/,
    )

    await abrir(view, 'claude')
    await abrir(view, 'codex')
    const resetCodex = detalhe('codex', 'Reset')
    assert.ok(resetCodex)
    const relsCodex = view.findAll({ type: 'RelativeTime' }).filter(n => n.path.startsWith(`${resetCodex.path}/`))
    assert.equal(relsCodex.length, 2)
    assert.deepEqual(
      relsCodex.map(n => n.props.at),
      [hoje1610, sex2000],
    )
    assert.match(resetCodex.text, locale === 'en' ? /5h today at 16:10 \(/ : /5h hoje às 16:10 \(/)
    assert.match(
      detalhe('codex', locale === 'en' ? 'Monthly' : 'Mensal')?.text ?? '',
      locale === 'en' ? /^12% · reset Jan 1$/ : /^12% · reset 01\/01$/,
    )
    assert.match(
      detalhe('codex', locale === 'en' ? 'Reset credits' : 'Créditos de reset')?.text ?? '',
      locale === 'en' ? /^1 available · expires Dec 23$/ : /^1 disponível · vence 23\/12$/,
    )

    await abrir(view, 'codex')
    await abrir(view, 'semreset')
    assert.equal(detalhe('semreset', 'Reset'), null)
    assert.equal(detalhe('semreset', locale === 'en' ? 'Monthly' : 'Mensal'), null)
    assert.equal(detalhe('semreset', locale === 'en' ? 'Reset credits' : 'Créditos de reset'), null)
  })

  test(`${locale}: vaga em uso com tarefa do worker real mostra título, atividade traduzida e botão Abrir terminal`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'painel-vaga-'))
    try {
      const p = paths(home)
      const dir = join(p.vagas, 'codex.lock1')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'dispatch'), 'ctx_real')
      writeFileSync(join(dir, 'desde'), String(AGORA - 12 * 60_000))
      const e = await montarEstado(
        p,
        cfg([conta('codex', { agente: 'codex' })]),
        null,
        {
          ...AMBIENTE_VAZIO,
          tarefas: new Map([
            [
              'ctx_real',
              {
                titulo: 'Escritor — #462 item 1',
                worktree: 'marco1-462-a-imports-08',
                atividade: 'working',
                terminal: 'term_real',
              },
            ],
          ]),
        },
        AGORA,
      )
      view = await mount(panel, { locale, host: hostCom(e) })
      await abrir(view, 'codex')
      assert.ok(view.find({ type: 'Text', text: 'Escritor — #462 item 1' }))
      assert.ok(
        view.find({
          type: 'Text',
          text: locale === 'en' ? /marco1-462-a-imports-08 · working · / : /marco1-462-a-imports-08 · trabalhando · /,
        }),
      )
      assert.ok(view.find({ type: 'Button', text: locale === 'en' ? 'Open terminal' : 'Abrir terminal' }))
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
}

for (const [locale, tabela, pasta, cli] of [
  [
    'pt-BR',
    'Contas do pool',
    /Situação.*não configurada nesta máquina: pasta C:\\h\\\.claude-team não existe/,
    /Situação.*não configurada nesta máquina: codex não instalado/,
  ],
  [
    'en',
    'Pool accounts',
    /Status.*not set up on this machine: folder C:\\h\\\.claude-team does not exist/,
    /Status.*not set up on this machine: codex not installed/,
  ],
] as const) {
  test(`${locale}: conta não configurada tem – na linha, Situação com o motivo e nenhum bloco Atenção`, async () => {
    const e = await estadoReal({
      orca: { rodando: true, versao: null },
      medidas: [
        medida('alfa', { estado: 'nao_configurada', erro: 'pasta_ausente:C:\\h\\.claude-team' }),
        medida('beta', { estado: 'nao_configurada', erro: 'cli_ausente:codex' }),
      ],
    })
    view = await mount(panel, { locale, host: hostCom(e) })
    assert.equal(view.find({ type: 'Callout', text: /Atenção|Attention/ }), null)
    assert.deepEqual(
      ['alfa', 'beta'].map(k => [celula(view!, k, 'h5'), celula(view!, k, 'semanal')]),
      [
        ['–', '–'],
        ['–', '–'],
      ],
    )
    await abrir(view, 'alfa')
    assert.ok(tem(view, lista(tabela), pasta))
    await abrir(view, 'alfa')
    await abrir(view, 'beta')
    assert.ok(tem(view, lista(tabela), cli))
    assert.equal(tem(view, lista(tabela), /⚠/), null)
  })
}

/** Chaves de todos os níveis, em ordem estável (função = folha). */
const chaves = (o: unknown, prefixo = ''): string[] =>
  o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => chaves(v, `${prefixo}${k}.`)) : [prefixo]

test('pt e en têm as mesmas chaves em todos os níveis', () => {
  assert.deepEqual(chaves(textosPara('en')).sort(), chaves(textosPara('pt')).sort())
})
