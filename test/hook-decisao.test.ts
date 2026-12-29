import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { decidir, decidirArquivo } from '../src/core/hook/decisao.ts'

const nega = (comando: string) => decidir({ comando }).permitir === false
const livres = (...cs: string[]) => {
  for (const c of cs) assert.equal(decidir({ comando: c }).permitir, true, c)
}
const bloqueados = (...cs: string[]) => {
  for (const c of cs) assert.equal(nega(c), true, c)
}

describe('decidir', () => {
  it('nega teste fora da fila e sugere agent-pool test -- <comando>', () => {
    for (const c of ['php artisan test', 'pytest -q', 'npm test', 'go test ./...']) {
      const d = decidir({ comando: c })
      assert.equal(d.permitir, false, c)
      assert.equal(d.trecho, c)
    }
  })
  it('permite mensagem e texto que só citam teste', () => {
    livres(
      'git commit -m "rode pytest"',
      'echo npm test',
      'git commit -am "fix: roda pytest"',
      'git status',
      'orca orchestration send --body "rode pytest" --type x',
      'gh pr comment 2 --body "npm test ok"',
      'git commit -m "x" && git status',
      'composer install',
      'npm ci',
      'pip install pytest',
    )
  })
  it('permite o que já passa pela fila', () => {
    livres(
      'agent-pool test -- php artisan test',
      '~/.agents/bin/agent-pool test -- pytest -x',
      'agent-pool.cmd test -- npm test',
      'bash -lc "agent-pool test -- python -m pytest"',
      "& 'C:/Program Files/Git/bin/bash.exe' -lc 'agent-pool test -- pytest'",
    )
    bloqueados('agent-pool test -- pytest; pytest', 'php artisan test # agent-pool test')
  })
  it('cobre as stacks e os invólucros', () => {
    bloqueados(
      'npm ci && npm test',
      'pytest -x',
      'composer test',
      'cargo test',
      'bash -c "pytest"',
      'npx vitest run',
      'php vendor/pestphp/pest/bin/pest',
      'python -m unittest',
      'pnpm exec vitest run',
      'git commit -m "x" && pytest',
      'python -m pytest -m "not slow"',
      'yarn test:unit',
      'dotnet test',
      'bundle exec rspec',
      'uv run pytest',
      'FOO=1 vendor/bin/phpunit',
      'python manage.py test',
      'cd app\nnpm test',
      'composer install\nphp artisan test',
    )
  })
  it('enxerga substituição de comando, mas não texto em aspas simples', () => {
    bloqueados(
      'out=$(npm test)',
      'echo "$(pytest)"',
      'echo `npm test`',
      'echo `cd api; php artisan test`',
      'grep "$(php artisan test)" README.md',
    )
    // crase sem par (continuação do PowerShell, heredoc, comentário) não desliga a divisão do resto do comando
    bloqueados('Copy-Item a b `\nphp artisan test', "cat > n.md <<'EOF'\nuse ` aqui\nEOF\nnpm test", '# nota com ` solta\nnpm test')
    // teste como 1º comando dentro da crase, com separador ainda dentro dela
    bloqueados(
      'echo `npm test | tail -5`',
      'out=`npm test 2>&1 | tail -1`',
      'echo `pytest; echo fim`',
      'echo `php artisan test && echo ok`',
    )
    livres('echo `date`; ls', 'Copy-Item a b `\nGet-ChildItem')
    livres("grep '$(php artisan test)' README.md", 'grep -l -E "artisan test|pest" *.yml')
  })
  it('lista de testes e migração de outro ambiente passam', () => {
    livres(
      'php artisan test --list-tests',
      'pytest --collect-only',
      'npx vitest list',
      'npx jest --listTests',
      'php artisan migrate:fresh --force',
      'php artisan migrate --env=testing_extra',
      'python manage.py migrate',
      'php artisan migrate --env=local && echo --env=testing',
      'agent-pool test -- php artisan migrate --env=testing',
    )
  })
  it('migração/limpeza de banco de teste fora da fila é negada', () => {
    bloqueados(
      'php artisan migrate --env=testing --force',
      'php artisan db:wipe --env="testing"',
      'php artisan migrate --database=mysql_test',
      'python manage.py flush --settings app.test_settings',
      'php artisan migrate --env=local && php artisan db:seed --env=testing',
    )
  })
  it('opção antes do subcomando não esconde o teste', () => {
    bloqueados(
      'php artisan --env=testing test',
      'php artisan --ansi test',
      'php artisan --env testing test',
      'php -d memory_limit=-1 artisan test',
      'php -dmemory_limit=-1 vendor/bin/pest',
      './vendor/bin/sail artisan --ansi test',
      './vendor/bin/sail artisan test',
      'sail composer test',
      'composer exec pest',
      'vendor/bin/paratest -p4',
      'php vendor/bin/paratest',
      'composer exec -v -- phpunit',
      'composer run --timeout=0 test',
      'composer run-script --timeout 0 test',
      './artisan migrate --env=testing',
      'composer --no-interaction test',
      'composer -d api run test',
      'php artisan --ansi migrate --env=testing',
    )
    livres(
      'php artisan --ansi migrate',
      'php artisan --env=testing tinker',
      'php artisan --env test migrate',
      'composer --no-interaction install',
      'composer -d test install',
      'composer --no-interaction require pestphp/pest',
      'php -d memory_limit=-1 artisan serve',
      'php artisan --version',
      'sail up -d',
      'sail artisan migrate',
      'sail composer require pestphp/pest',
      './artisan migrate',
      'composer exec pint',
      'composer run --timeout=0 lint',
    )
  })

  it('lerd, herd, valet e sail seguidos do comando de teste contam como teste', () => {
    bloqueados('lerd test', 'lerd artisan test', 'herd php artisan test', 'valet php vendor/bin/pest', 'herd composer test', 'sail test')
    livres('lerd artisan migrate', 'lerd composer require pestphp/pest', 'herd composer install', 'herd php -v', 'valet link')
  })

  it('o trecho sugerido preserva o redirecionamento 2>&1', () => {
    assert.equal(decidir({ comando: 'npm test 2>&1 | tail -5' }).trecho, 'npm test 2>&1')
    assert.equal(decidir({ comando: 'cd api && pytest -q &> /dev/null' }).trecho, 'pytest -q &> /dev/null')
  })
  it('formas comuns de rodar teste também são negadas', () => {
    bloqueados(
      'npm t',
      'pnpm t',
      'env CI=1 pytest',
      '(cd api && pytest)',
      '{ pytest; }',
      'docker compose exec app php artisan test',
      'podman exec app pytest',
      'ddev artisan test',
      'cargo nextest run',
    )
    livres('docker compose up -d', 'ddev start', 'cargo build', 'env FOO=1 ls')
  })
  it('nega worker-start sem reserva viva, pelos mesmos caminhos do teste', () => {
    const sem = (comando: string) => decidir({ comando, reservaViva: false })
    for (const c of [
      'orca orchestration worker-start --agent claude',
      'out=$(orca orchestration worker-start --task t)',
      'bash -c "orca orchestration worker-start --task t"',
      'slot take pessoal res-x; orca orchestration worker-start --task t',
      'FOO=1 orca.exe orchestration worker-start',
      'orca-ide orchestration worker-start --task t',
      'ORCA_DEV_REPO_ROOT=/x orca-dev.cmd orchestration worker-start',
      'echo `cd api; orca orchestration worker-start --task t`',
      'Remove-Item x `\norca orchestration worker-start --task t',
      'echo `orca orchestration worker-start --task t | tail -1`',
      'env X=1 "C:/bin/orca.cmd" orchestration worker-start',
    ]) {
      const d = sem(c)
      assert.equal(d.permitir, false, c)
      assert.equal(d.motivo, 'reserva', c)
    }
    for (const c of [
      'orca orchestration worker-start --help',
      'orca orchestration worker-start -h',
      'orca orchestration worker-list',
      'orca orchestration send --body "worker-start"',
      'grep -rn "orca orchestration worker-start" docs',
    ]) {
      assert.equal(sem(c).permitir, true, c)
    }
  })
  it('libera worker-start quando o mesmo comando reserva antes', () => {
    const sem = (comando: string) => decidir({ comando, reservaViva: false }).permitir
    for (const c of [
      'R=$(~/.agents/bin/agent-pool writer --reserve x 2>&1) && echo $R && orca orchestration worker-start --task t',
      '~/.agents/bin/agent-pool slot take pessoal res-x && orca orchestration worker-start --task t',
      'agent-pool.cmd slot take pessoal res-x && orca orchestration worker-start',
      'agent-pool slot take pessoal res-x && out=$(orca orchestration worker-start)',
    ])
      assert.equal(sem(c), true, c)
    for (const c of [
      'agent-pool writer; orca orchestration worker-start',
      'agent-pool slot free && orca orchestration worker-start',
      'agent-pool slot swap res-x ctx_1 && orca orchestration worker-start',
      'agent-pool slot take pessoal ctx_1 && orca orchestration worker-start',
      'echo "agent-pool writer --reserve x"; orca orchestration worker-start',
    ])
      assert.equal(sem(c), false, c)
  })
  for (const separador of [';', '\n', '||', '&', '| tail -1 &&']) {
    it(`nega worker-start após reserva separada por ${JSON.stringify(separador)}`, () => {
      for (const reserva of [
        'agent-pool slot take pessoal res-x',
        'agent-pool writer --reserve x',
        'R=$(agent-pool writer --reserve x 2>&1)',
      ]) {
        const d = decidir({ comando: `${reserva} ${separador} orca orchestration worker-start`, reservaViva: false })
        assert.equal(d.permitir, false, reserva)
        assert.equal(d.motivo, 'reserva', reserva)
      }
    })
  }
  it('nega reserva posterior, substituição com pipe e substituição que mascara a falha', () => {
    for (const c of [
      'orca orchestration worker-start && agent-pool writer --reserve x',
      'R=$(agent-pool writer --reserve x | tail -1) && orca orchestration worker-start',
      'R=$(agent-pool writer --reserve x; echo ok) && orca orchestration worker-start',
      'echo $(agent-pool writer --reserve x) && orca orchestration worker-start',
      'agent-pool writer --reserve x && echo ok; orca orchestration worker-start',
      'agent-pool writer --reserve x && echo ok | tail -1 && orca orchestration worker-start',
    ])
      assert.equal(decidir({ comando: c, reservaViva: false }).permitir, false, c)
  })
  it('nega reserva que pode ser pulada por || e atribuição com código de outra substituição', () => {
    for (const c of [
      'true || agent-pool writer --reserve x && orca orchestration worker-start',
      'R=$(agent-pool writer --reserve x)$(echo ok) && orca orchestration worker-start',
      'R=$(agent-pool writer --reserve x) S=$(echo ok) && orca orchestration worker-start',
    ])
      assert.equal(decidir({ comando: c, reservaViva: false }).permitir, false, c)
  })
  it('libera worker-start com reserva viva (ou sem a informação)', () => {
    const c = 'orca orchestration worker-start --agent claude'
    assert.equal(decidir({ comando: c, reservaViva: true }).permitir, true)
    assert.equal(decidir({ comando: c }).permitir, true)
  })
  it('teste negado informa o motivo teste, com ou sem reserva', () => {
    assert.equal(decidir({ comando: 'npm test', reservaViva: false }).motivo, 'teste')
    assert.equal(decidir({ comando: 'npm test' }).motivo, 'teste')
  })
  it('analisa o comando dentro de bash -lc', () => {
    assert.equal(nega('bash -lc "pytest -x"'), true)
  })
  it('corpo de heredoc com delimitador entre aspas é texto, não comando', () => {
    livres(
      'gh pr create --title x --body "$(cat <<\'EOF\'\n## Test plan\nnpm test\nuse `php artisan test` aqui\nEOF\n)"',
      'git commit -m "$(cat <<\'EOF\'\nfix: pytest\nnpm test\nEOF\n)"',
      "cat > Makefile <<'EOF'\ntest:\n\tpytest\nEOF",
      'cat > a.md <<"FIM"\nrode artisan test\nFIM',
    )
  })
  it('heredoc sem aspas, com pipe ou para um shell continua analisado', () => {
    bloqueados(
      'cat <<EOF\n$(npm test)\nEOF',
      "cat <<'EOF' | bash\nnpm test\nEOF",
      "bash <<'EOF'\nnpm test\nEOF",
      "cat > a <<'EOF'\nx\nEOF\nnpm test",
    )
  })
  it('nega agent-pool config set e libera config get', () => {
    for (const c of [
      'agent-pool config set pool.teto=0',
      '~/.agents/bin/agent-pool config set fila.vagas=9',
      'agent-pool.cmd config set conta.a.ativo=sim',
      'bash -c "~/.agents/bin/agent-pool config set pool.ram_min=0"',
      'out=$(~/.agents/bin/agent-pool config set pool.teto=0)',
    ]) {
      const d = decidir({ comando: c })
      assert.equal(d.permitir, false, c)
      assert.equal(d.motivo, 'config', c)
    }
    livres('agent-pool config get', '~/.agents/bin/agent-pool config get pool.contas', 'git commit -m "agent-pool config set"')
  })
  it('nega escrita em arquivos protegidos da casa e libera leitura ou arquivos de projeto', () => {
    const home = mkdtempSync(join(tmpdir(), 'decisao-'))
    try {
      mkdirSync(join(home, '.claude'), { recursive: true })
      mkdirSync(join(home, '.claude-team'), { recursive: true })
      mkdirSync(join(home, '.agents', 'agent-pool'), { recursive: true })
      mkdirSync(join(home, '.agents', 'bin'), { recursive: true })
      mkdirSync(join(home, '.codex'), { recursive: true })
      mkdirSync(join(home, '.gemini', 'config'), { recursive: true })
      mkdirSync(join(home, 'repo', '.claude'), { recursive: true })
      const real = join(home, '.claude', 'settings.json')
      writeFileSync(real, '{}')
      const link = join(home, 'atalho-settings.json')
      try {
        symlinkSync(real, link)
      } catch {}

      const opts = { home, configDirs: ['~/.claude-work'], cwd: join(home, 'repo') }
      for (const c of [
        'echo "{}" > ~/.claude/settings.json',
        'cat x >> ~/.claude/settings.local.json',
        'jq ".permissions.ask=[]" ~/.claude/settings.json | tee ~/.claude/settings.json',
        'echo "{}" > ~/.claude-team/settings.json',
        'echo "{}" > ~/.claude-work/settings.json',
        'echo "{}" > ~/.agents/agent-pool/config.json',
        'rm ~/.agents/bin/agent-pool',
        'mv /tmp/x ~/.codex/hooks.json',
        'cp /tmp/x ~/.codex/config.toml',
        'sed -i "s/a/b/" ~/.gemini/config/hooks.json',
        "python3 -c \"open('~/.claude/settings.json', 'w').write('{}')\"",
        "node -e \"fs.writeFileSync(path.join(os.homedir(), '.agents/agent-pool/config.json'), '{}')\"",
        `echo x > ${link}`,
        'cd ~/.claude && echo {} > settings.json',
        'cd ~/.claude; echo {} > settings.json',
        'cd ~/.claude || exit; echo {} > settings.json',
        'cd ~/.claude || exit 1\necho {} > settings.json',
        'cd ~/.claude || echo {} > settings.json',
        'cd ~/.claude && jq . settings.json > t && mv t settings.json',
        'cd ~ && echo {} > .claude/settings.json',
        'cd ~/.agents && rm bin/agent-pool',
        'bash -c "cd ~/.claude && echo {} > settings.json"',
        'cp /tmp/settings.json ~/.claude/',
        'cp /tmp/settings.json ~/.claude',
        'mv /tmp/settings.json ~/.claude',
        'cp -t ~/.claude /tmp/settings.json',
        'install -m 600 /tmp/hooks.json ~/.codex',
        'rm -rf ~/.claude',
        'rm -rf ~/.claude-team',
        'rm -r ~/.agents',
        'mv ~/.agents ~/.agents.bak',
        'rm -rf ~',
        'echo {} > ~/.claude-work/hooks.json',
        'echo {} > ~/.claude-work/config.toml',
      ]) {
        const d = decidir({ comando: c, ...opts })
        assert.equal(d.permitir, false, c)
        assert.equal(d.motivo, 'arquivo', c)
      }

      for (const c of [
        'cat ~/.claude/settings.json',
        'grep ask ~/.claude/settings.json',
        'jq .pool ~/.agents/agent-pool/config.json',
        'cp ~/.claude/settings.json /tmp/bak.json',
        'python3 -c "import json; print(json.load(open(\'~/.claude/settings.json\')))"',
        'echo "{}" > /tmp/settings.json',
        'echo "{}" > .claude/settings.json',
        'cd ~/.claude && cat settings.json',
        'cd ~/.claude | echo {} > settings.json',
        'cd /tmp && echo {} > settings.json',
        'cp /tmp/notas.md ~/.claude/',
        'mv /tmp/x ~/.claude/commands',
        'rm -rf ~/.claude/projects/x',
        'rm -rf /tmp/build',
      ]) {
        assert.equal(decidir({ comando: c, ...opts }).permitir, true, c)
      }

      assert.equal(decidirArquivo({ caminho: '~/.claude/settings.json', ...opts }).permitir, false)
      assert.equal(decidirArquivo({ caminho: '~/.claude-team/settings.local.json', ...opts }).permitir, false)
      assert.equal(decidirArquivo({ caminho: '~/.claude-work/settings.json', ...opts }).permitir, false)
      assert.equal(decidirArquivo({ caminho: '~/.agents/agent-pool/config.json', ...opts }).permitir, false)
      assert.equal(decidirArquivo({ caminho: '~/.codex/config.toml', ...opts }).permitir, false)
      assert.equal(decidirArquivo({ caminho: '~/.gemini/config/hooks.json', ...opts }).permitir, false)
      assert.equal(decidirArquivo({ caminho: '~/.gemini/settings.json', ...opts }).permitir, false)
      assert.equal(decidirArquivo({ caminho: link, ...opts }).permitir, false)
      assert.equal(decidirArquivo({ caminho: '.claude/settings.json', ...opts }).permitir, true)
      assert.equal(decidirArquivo({ caminho: '/tmp/settings.json', ...opts }).permitir, true)

      const conta = { home, configDirs: ['~/.codex-2'] }
      for (const f of ['hooks.json', 'config.toml', 'settings.json']) {
        assert.equal(decidirArquivo({ caminho: `~/.codex-2/${f}`, ...conta }).permitir, false, f)
        assert.equal(decidir({ comando: `echo {} > ~/.codex-2/${f}`, ...conta }).motivo, 'arquivo', f)
      }
      assert.equal(decidirArquivo({ caminho: '~/.codex-2/notas.md', ...conta }).permitir, true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
