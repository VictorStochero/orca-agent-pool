import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { OrcaCli, ResultadoOrca } from '../core/tipos.ts'
import { criarLeitorTarefas, nomeWorktree } from './tarefas.ts'

function cliFake(responder: (args: string[]) => ResultadoOrca): { cli: OrcaCli; chamadas: string[][] } {
  const chamadas: string[][] = []
  return {
    chamadas,
    cli: {
      async run(args) {
        chamadas.push(args)
        return responder(args)
      },
    },
  }
}

const ok = (result: unknown): ResultadoOrca => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: '' })
const erro = (code = 1, stdout = '', stderr = 'falha'): ResultadoOrca => ({ code, stdout, stderr })

test('nomeWorktree extrai o último segmento de <repoId>::<caminho> em POSIX e Windows', () => {
  assert.equal(nomeWorktree('repo-1::/home/victor/Projetos/marco1-462-a-imports-08'), 'marco1-462-a-imports-08')
  assert.equal(nomeWorktree('repo-1::/home/victor/Projetos/marco1-462-a-imports-08/'), 'marco1-462-a-imports-08')
  assert.equal(nomeWorktree('repo-1::C:\\Users\\victor\\Projetos\\wt-win\\'), 'wt-win')
  assert.equal(nomeWorktree('/work/sem-repo'), 'sem-repo')
  assert.equal(nomeWorktree('repo-1::'), null)
  assert.equal(nomeWorktree(''), null)
  assert.equal(nomeWorktree(null), null)
})

test('resolve dispatch com tarefa (task-list em { tasks } e em array), ignora provisória res- e reaproveita cache entre ciclos', async () => {
  const { cli, chamadas } = cliFake(args => {
    if (args[1] === 'worker-show') {
      const id = args[args.indexOf('--dispatch') + 1]
      if (id === 'ctx_1')
        return ok({
          dispatchId: 'ctx_1',
          taskId: 'task_1',
          runId: 'run_a',
          workspace: 'repo::/work/marco1-462-a-imports-08',
          terminal: 'term_1',
          terminalState: 'active',
          activity: 'working',
          liveness: 'live',
        })
      if (id === 'ctx_2')
        return ok({
          dispatchId: 'ctx_2',
          taskId: 'task_2',
          runId: 'run_b',
          workspace: 'repo::C:\\work\\wt-dois',
          terminal: null,
          activity: 'idle',
          liveness: 'live',
        })
    }
    if (args[1] === 'task-list') {
      const run = args[args.indexOf('--run') + 1]
      if (run === 'run_a') return ok({ tasks: [{ id: 'task_1', status: 'dispatched', title: 'Escritor — #462 item 1' }], runId: 'run_a' })
      if (run === 'run_b') return ok([{ id: 'task_2', status: 'dispatched', title: 'Revisor — <b>sem html</b>' }])
    }
    return erro()
  })

  const leitor = criarLeitorTarefas(cli)
  const primeiro = await leitor.coletar(['res-abc', 'ctx_1', 'ctx_2', 'ctx_1'])
  assert.equal(primeiro.has('res-abc'), false)
  assert.deepEqual(primeiro.get('ctx_1'), {
    titulo: 'Escritor — #462 item 1',
    worktree: 'marco1-462-a-imports-08',
    atividade: 'working',
    terminal: 'term_1',
  })
  assert.deepEqual(primeiro.get('ctx_2'), {
    titulo: 'Revisor — <b>sem html</b>',
    worktree: 'wt-dois',
    atividade: 'idle',
    terminal: null,
  })
  assert.equal(chamadas.length, 4) // 2 worker-show + 2 task-list (res-abc nunca chama o CLI)

  // Segundo ciclo com os mesmos dispatches: task-list fica no cache (0 chamadas novas), worker-show é relido.
  const segundo = await leitor.coletar(['ctx_1', 'ctx_2'])
  assert.equal(chamadas.filter(c => c[1] === 'task-list').length, 2)
  assert.equal(chamadas.filter(c => c[1] === 'worker-show').length, 4)
  assert.deepEqual(segundo.get('ctx_1'), primeiro.get('ctx_1'))

  // Dispatch que saiu das vagas é podado do cache; se reaparecer, consulta task-list de novo.
  const terceiro = await leitor.coletar(['ctx_1'])
  assert.equal(terceiro.has('ctx_2'), false)
  assert.equal(chamadas.filter(c => c[1] === 'task-list').length, 2)
  await leitor.coletar(['ctx_1', 'ctx_2'])
  assert.equal(chamadas.filter(c => c[1] === 'task-list').length, 3)
})

test('duas coletas com activity diferente atualizam o detalhe sem repetir task-list; worker morto remove terminal', async () => {
  let fase: 'working' | 'idle' | 'morto' = 'working'
  const { cli, chamadas } = cliFake(args => {
    if (args[1] === 'worker-show') {
      if (fase === 'working')
        return ok({
          dispatchId: 'ctx_1',
          taskId: 't1',
          runId: 'r1',
          workspace: 'r::/w/wt-um',
          terminal: 'term_1',
          terminalState: 'active',
          activity: 'working',
          liveness: 'live',
        })
      if (fase === 'idle')
        return ok({
          dispatchId: 'ctx_1',
          taskId: 't1',
          runId: 'r1',
          workspace: 'r::/w/wt-um',
          terminal: 'term_1',
          terminalState: 'active',
          activity: 'idle',
          liveness: 'live',
        })
      return ok({
        dispatchId: 'ctx_1',
        taskId: 't1',
        runId: 'r1',
        workspace: 'r::/w/wt-um',
        terminal: 'term_1',
        terminalState: 'closed',
        activity: 'working',
        liveness: 'dead',
      })
    }
    if (args[1] === 'task-list') return ok({ tasks: [{ id: 't1', status: 'dispatched', title: 'Tarefa viva' }] })
    return erro()
  })

  const leitor = criarLeitorTarefas(cli)
  assert.deepEqual((await leitor.coletar(['ctx_1'])).get('ctx_1'), {
    titulo: 'Tarefa viva',
    worktree: 'wt-um',
    atividade: 'working',
    terminal: 'term_1',
  })

  fase = 'idle'
  assert.deepEqual((await leitor.coletar(['ctx_1'])).get('ctx_1'), {
    titulo: 'Tarefa viva',
    worktree: 'wt-um',
    atividade: 'idle',
    terminal: 'term_1',
  })

  fase = 'morto'
  assert.deepEqual((await leitor.coletar(['ctx_1'])).get('ctx_1'), {
    titulo: 'Tarefa viva',
    worktree: 'wt-um',
    atividade: 'stopped',
    terminal: null,
  })
  assert.equal(chamadas.filter(c => c[1] === 'task-list').length, 1)
  assert.equal(chamadas.filter(c => c[1] === 'worker-show').length, 3)
})

test('dois workers da mesma run chamam task-list uma única vez na mesma coleta', async () => {
  const { cli, chamadas } = cliFake(args => {
    if (args[1] === 'worker-show') {
      const id = args[args.indexOf('--dispatch') + 1]
      return ok({
        dispatchId: id,
        taskId: `t_${id}`,
        runId: 'run_x',
        workspace: 'r::/w/a',
        terminal: `term_${id}`,
        activity: 'working',
        liveness: 'live',
      })
    }
    if (args[1] === 'task-list')
      return ok({
        tasks: [
          { id: 't_ctx_a', status: 'dispatched', title: 'Tarefa A' },
          { id: 't_ctx_b', status: 'dispatched', title: 'Tarefa B' },
        ],
      })
    return erro()
  })
  const leitor = criarLeitorTarefas(cli)
  const r = await leitor.coletar(['ctx_a', 'ctx_b'])
  assert.equal(r.get('ctx_a')?.titulo, 'Tarefa A')
  assert.equal(r.get('ctx_b')?.titulo, 'Tarefa B')
  assert.equal(chamadas.filter(c => c[1] === 'task-list').length, 1)
})

test('dispatch sem tarefa (ou dispatch_not_found) é cacheado como ausente; erro transitório do CLI tenta de novo no próximo ciclo', async () => {
  let orcaNoAr = false
  const { cli, chamadas } = cliFake(args => {
    if (args[1] === 'worker-show') {
      const id = args[args.indexOf('--dispatch') + 1]
      if (id === 'ctx_sem_tarefa') return ok({ dispatchId: id, workspace: 'r::/w/a', activity: 'working', liveness: 'live' })
      if (id === 'ctx_encerrado')
        return { code: 1, stdout: JSON.stringify({ ok: false, error: { code: 'dispatch_not_found' } }), stderr: '' }
      if (id === 'ctx_flaky') {
        if (!orcaNoAr) return erro(1, '', 'orca fora do ar')
        return ok({
          dispatchId: id,
          taskId: 'task_ok',
          runId: 'run_ok',
          workspace: 'r::/w/ok',
          terminal: 'term_ok',
          activity: 'working',
          liveness: 'live',
        })
      }
    }
    if (args[1] === 'task-list') return ok({ tasks: [{ id: 'task_ok', status: 'dispatched', title: 'Voltou' }] })
    return erro()
  })

  const leitor = criarLeitorTarefas(cli)
  const a = await leitor.coletar(['ctx_sem_tarefa', 'ctx_encerrado', 'ctx_flaky'])
  assert.equal(a.size, 0)
  assert.equal(chamadas.length, 3)

  // Orca voltou: só ctx_flaky é consultado de novo (os definitivos seguem no cache).
  orcaNoAr = true
  const b = await leitor.coletar(['ctx_sem_tarefa', 'ctx_encerrado', 'ctx_flaky'])
  assert.equal(b.get('ctx_flaky')?.titulo, 'Voltou')
  assert.equal(b.has('ctx_sem_tarefa'), false)
  assert.equal(b.has('ctx_encerrado'), false)
  assert.deepEqual(
    chamadas.slice(3).map(c => c[1]),
    ['worker-show', 'task-list'],
  )
})

test('terminal fechado ou liveness morto omite terminal e marca atividade como stopped; limparTerminal remove o handle até a próxima leitura', async () => {
  let falhaShow = false
  const { cli } = cliFake(args => {
    if (args[1] === 'worker-show') {
      if (falhaShow) return erro()
      const id = args[args.indexOf('--dispatch') + 1]
      if (id === 'ctx_morto')
        return ok({
          dispatchId: id,
          taskId: 't1',
          runId: 'r1',
          workspace: 'r::/w/a',
          terminal: 'term_morto',
          terminalState: 'closed',
          activity: 'working',
          liveness: 'dead',
        })
      return ok({
        dispatchId: id,
        taskId: 't2',
        runId: 'r1',
        workspace: 'r::/w/b',
        terminal: 'term_vivo',
        terminalState: 'active',
        activity: 'working',
        liveness: 'live',
      })
    }
    return ok({
      tasks: [
        { id: 't1', status: 'dispatched', title: 'Morta' },
        { id: 't2', status: 'dispatched', title: 'Viva' },
      ],
    })
  })
  const leitor = criarLeitorTarefas(cli)
  const r = await leitor.coletar(['ctx_morto', 'ctx_vivo'])
  assert.deepEqual(r.get('ctx_morto'), { titulo: 'Morta', worktree: 'a', atividade: 'stopped', terminal: null })
  assert.equal(r.get('ctx_vivo')?.terminal, 'term_vivo')

  leitor.limparTerminal('term_vivo')
  falhaShow = true
  const depois = await leitor.coletar(['ctx_morto', 'ctx_vivo'])
  assert.equal(depois.get('ctx_vivo')?.terminal, null)
})
