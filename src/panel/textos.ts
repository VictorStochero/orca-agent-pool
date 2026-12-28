import { env } from 'orca'
import type { CodigoErro } from '../protocol'
import { erroMedida, textosComuns } from '../textos-comuns'

const pct = (v: number | null) => (v === null ? '-' : `${v}%`)

const SETE_DIAS_MS = 7 * 86_400_000
const UM_DIA_MS = 86_400_000

const mesmoDia = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

function formatadoresData(locale: 'pt-BR' | 'en-US') {
  const wd = new Intl.DateTimeFormat(locale, { weekday: 'short' })
  const dm =
    locale === 'pt-BR'
      ? new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit' })
      : new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
  const hm = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const hoje = locale === 'pt-BR' ? 'hoje às' : 'today at'
  const as = locale === 'pt-BR' ? 'às' : 'at'
  return {
    /** Ex.: `hoje às 16:10` ou `sex. 18/12 às 20:00` (en: `today at 16:10` / `Fri Dec 18 at 20:00`). */
    resetLongo(ts: number, agora: number): string {
      const d = new Date(ts)
      if (mesmoDia(d, new Date(agora))) return `${hoje} ${hm.format(d)}`
      return `${wd.format(d)} ${dm.format(d)} ${as} ${hm.format(d)}`
    },
    /** Ex.: `16:10`, `sex. 20:00` ou `01/01 20:00` (para limites separados). */
    resetCurto(ts: number, agora: number): string {
      const d = new Date(ts)
      if (mesmoDia(d, new Date(agora))) return hm.format(d)
      const diff = ts - agora
      if (diff > -UM_DIA_MS && diff < SETE_DIAS_MS) return `${wd.format(d)} ${hm.format(d)}`
      return `${dm.format(d)} ${hm.format(d)}`
    },
    /** Ex.: `01/01` (en: `Jan 1`). */
    diaMes: (ts: number) => dm.format(new Date(ts)),
    /** Dentro de 7 dias: `ter. 15/12` (en: `Tue Dec 15`); mais adiante: `23/12` (en: `Dec 23`). */
    vence(ts: number, agora: number): string {
      const d = new Date(ts)
      const diff = ts - agora
      return diff >= -UM_DIA_MS && diff < SETE_DIAS_MS ? `${wd.format(d)} ${dm.format(d)}` : dm.format(d)
    },
  }
}

const dataPt = formatadoresData('pt-BR')
const dataEn = formatadoresData('en-US')

const pt = {
  titulo: 'Pool de agentes e fila de testes',
  atualizar: 'Atualizar',
  atualizando: 'Atualizando…',
  salvar: 'Salvar',
  descartar: 'Descartar',
  gravando: 'Gravando…',
  salvo: 'Salvo.',
  marcado: 'marcado',
  desmarcado: 'desmarcado',
  verMais: 'ver mais',
  verMenos: 'ver menos',
  nadaAlterado: 'Nada alterado.',
  carregando: 'Carregando o estado',
  semDados: 'Sem dados',
  coletorNaoRespondeu: 'O coletor não respondeu.',
  coletorFalhou: (codigo: string) => `Coletor falhou (${codigo})`,
  // Erros do worker por `code`; sem entrada (ex.: config_recusada), vale a mensagem do validador.
  erros: {
    config_vazia: 'Nada para gravar',
    agente_invalido: 'Agente sem suporte a hooks',
    hooks_falhou: 'Não foi possível alterar o hook',
    instalacao_recusada: 'Instalação não permitida',
    instalacao_falhou: 'Falha na instalação',
  } satisfies Record<Exclude<CodigoErro, 'config_recusada'>, string>,
  // Códigos de validação da config (os mesmos do CLI); o worker manda `chave: codigo`.
  codigosConfig: textosComuns.pt.codigosConfig,
  // Códigos que o worker embute em mensagens (hook, orca, skill); `orca_saiu:N` leva o código de saída.
  codigosTexto: { ...textosComuns.pt.errosHook, ...textosComuns.pt.outrosCodigos },
  orcaSaiu: (n: string) => `orca saiu com código ${n}`,
  alertas: {
    config_ilegivel: (detalhe: string) => `config.json ilegível: ${detalhe}`,
    orca_indisponivel: 'Orca indisponível: cota nativa e vagas recuperadas não são atualizadas',
    sem_login: (conta: string, detalhe?: string) =>
      detalhe === 'orca_congelada'
        ? `${conta}: sem login, e o Orca parou de medir esta conta. Confira o login no CLI da conta e depois atualize a cota no Orca (ou reinicie o Orca).`
        : `${conta}: sem login`,
    erro_medida: (conta: string, detalhe?: string) => `${conta}: ${pt.pool.erroMedida(detalhe)}`,
    teste_parado: (pid: number | null, onde: string) => `Teste parado (pid ${pid ?? '?'}) em ${onde}`,
    teste_sem_saida: (pid: number | null, onde: string, min: number) => `Teste sem saída há ${min} min (pid ${pid ?? '?'}) em ${onde}`,
  },
  atualizadoEm: 'Atualizado',
  plugin: 'Plugin',
  orca: 'Orca',
  orcaRodando: 'rodando',
  orcaForaDoAr: 'fora do ar',
  orcaVerificando: 'verificando',
  requisitos: {
    titulo: 'Requisitos',
    explica:
      'Tudo abaixo é obrigatório para o plugin fazer o que promete. Nada é instalado sem o seu clique: abra cada item para ver o que ele faz e o que vai gravar.',
    obrigatorio: 'Obrigatório',
    instalado: 'instalado',
    falta: 'falta',
    abrir: 'abra para ver o que faz',
    situacao: 'Situação',
    vaiGravar: 'Ao clicar em Instalar, grava em:',
    instalaOrca: 'Quem instala é o próprio Orca (orca skills install orchestration), na pasta de skills dele.',
    oQueFaz: {
      orca: 'O Orca roda este plugin: o painel, o worker e o comando agent-pool usam o runtime dele.',
      orchestration:
        'Skill do próprio Orca que dá aos agentes o orca orchestration (worker-start, send, worker_done): é com ela que o coordenador sobe os workers que o pool distribui.',
      skill:
        'Ensina os agentes o fluxo: reservar vaga com agent-pool writer --reserve antes do worker-start, passar a reserva ao dispatch com slot swap, rodar todo teste com agent-pool test e liberar a vaga no fim. Fica numa cópia em ~/.agents/skills/agent-pool, com um link na pasta de skills de cada agente das suas contas.',
      lancador:
        'O comando agent-pool que os agentes, a skill e os hooks chamam (writer, slot, test, hook). É um script curto que roda o CLI deste plugin com o runtime do Orca.',
      hooks:
        'Antes de usar shell ou editar configs no Claude Code, Codex, Antigravity (agy) e Gemini CLI, o agente chama agent-pool hook. O hook só lê a chamada, não envia nada pela rede e deixa passar o trabalho normal: recusa teste solto (como php artisan test ou npm test), dizendo o comando pela fila; recusa orca orchestration worker-start sem reserva de vaga; e impede agentes de alterar a própria config do pool ou os arquivos de permissões e hooks. Antes de gravar, guarda uma cópia do arquivo original em ~/.agents/agent-pool/state/backup/. No Codex, o próprio Codex pede para você confiar no hook na primeira vez.',
    },
    porque: {
      orca: 'Sem a versão 1.4.248 ou mais nova o plugin não roda. Atualize pelo Orca.',
      orchestration: 'Sem ela não há workers para o pool distribuir.',
      skill: 'Sem ela os agentes não sabem que o pool e a fila existem, e nada passa por eles.',
      lancador:
        'Sem ele nada do pool nem da fila funciona para os agentes. Depois de atualizar o plugin ou o Orca ele fica desatualizado e o painel pede para instalar de novo.',
      hooks:
        'Sem eles as regras valem só quando o agente lembra da skill: um teste solto pode derrubar a máquina ou corromper o banco de testes de outro agente, e um worker-start sem reserva passa do limite de vagas.',
    },
    instalar: 'Instalar',
    instalando: 'Instalando…',
    verificar: 'Verificar agora',
    verificando: 'Verificando…',
    naoVerificados: 'Requisitos não verificados.',
    instalados: 'Requisitos instalados. O painel já está pronto.',
    respostaInvalida: 'Resposta inesperada do worker ao instalar.',
    leituraInvalida: 'Não consegui reler os requisitos. Atualize para tentar de novo.',
    nomes: {
      orca: 'Orca',
      orchestration: 'Skill orchestration',
      skill: 'Skill agent-pool',
      lancador: 'Lançador agent-pool',
      hooks: 'Hooks dos agentes',
    },
    detalhe: {
      nao_verificado: (v: string) => `não verificado: ${v}`,
      versao: (v: string) => `versão ${v}`,
      versao_antiga: (v: string) => `versão ${v}; atualize o Orca`,
      instalada: 'instalada',
      instalada_editada: 'instalada (editada por você)',
      nao_instalada: 'não instalada',
      desatualizada: 'desatualizada ou sem o link de um agente',
      sem_origem: 'arquivos da skill ausentes no plugin',
      instalado: 'instalado',
      nao_instalado: 'não instalado',
      desatualizado: 'desatualizado: aponta para outra versão do plugin ou do Orca',
      hooks_nenhum: 'nenhum agente com hook nas suas contas',
      situacoes: { instalado: 'instalado', ausente: 'ausente', desatualizado: 'desatualizado', erro: 'erro' } as Record<string, string>,
    },
  },
  desinstalar: {
    titulo: 'Desinstalar',
    explica:
      'O Orca não avisa o plugin quando ele é removido. Antes de remover o plugin em Configurações → Plugins, desinstale aqui: tira os hooks de todos os agentes e pastas de conta, a skill (cópia e links), o lançador e ~/.agents/agent-pool (configuração, fila, vagas e backups). Se um arquivo de agente não puder ser alterado, a skill, o lançador e ~/.agents/agent-pool ficam; os hooks que já saíram de outros arquivos não voltam.',
    botao: 'Desinstalar tudo',
    confirmar: 'Confirmar: remover tudo',
    cancelar: 'Cancelar',
    removendo: 'Removendo…',
    feito: 'Tudo removido. Agora remova o plugin em Configurações → Plugins do Orca.',
  },
  dicaLinha: 'Clique numa linha para ver os detalhes.',
  rodape: {
    estrela: { antes: 'Gostou do Agent Pool? ', link: 'Deixe uma ⭐ no GitHub', depois: '.' },
    issue: { antes: 'Encontrou um problema ou tem uma sugestão? ', link: 'Abra uma issue', depois: '.' },
  },
  configuracoes: {
    titulo: 'Configurações',
    descricao: 'Fila, pool, contas, hooks, instalação e painel',
    pendentes: (n: number) => (n === 1 ? '1 alteração não salva' : `${n} alterações não salvas`),
    naoSalvas: (n: number) => (n === 1 ? '1 não salva' : `${n} não salvas`),
    assuntos: 'Assuntos das configurações',
    abas: { fila: 'Fila', pool: 'Pool', contas: 'Contas', imposicao: 'Hooks', instalacao: 'Instalação', painel: 'Painel' },
    contasAbas: { assuntos: 'Assuntos das contas', configurar: 'Configurar', cadastrar: 'Cadastrar' },
    linhas: {
      fila: 'Como os testes esperam a vez — ~/.agents/agent-pool/config.json',
      pool: 'Limites da máquina e como o escritor é escolhido — ~/.agents/agent-pool/config.json',
      contas:
        'Vagas, peso, papéis e ordem de cada conta — ~/.agents/agent-pool/config.json. As contas detectadas pelo Orca entram no pool sozinhas, marcadas como Não utilizar, até você ativá-las; as manuais são CLIs personalizados, cadastrados na aba "Cadastrar".',
      painel: 'Este painel — guardado no Orca',
    },
  },
  painel: {
    intervalo: 'Atualizar a cada (segundos)',
    dica: 'Coleta local feita pelo worker, sem IA e sem gastar tokens; valores baixos só aumentam o uso de CPU.',
    invalido: (min: number, max: number) => `Informe um número inteiro de ${min} a ${max}.`,
    notificar: 'Notificar pelo sistema',
    notificarDica: 'Teste parado ou sem saída, conta sem login e cota acima do alerta.',
  },

  fila: {
    titulo: 'Testes na fila',
    explica:
      'Os testes esperam a vez numa fila para a máquina não sobrecarregar: cada fila libera um número de vagas e o teto limita o total de testes ao mesmo tempo.',
    modos: { global: 'Global', banco: 'Por banco', projeto: 'Por projeto' } as Record<string, string>,
    resumo: (execucao: number, aguardando: number, teto: number, modo: string) =>
      `${execucao} em execução · ${aguardando} aguardando · teto ${teto} · Modo ${modo}`,
    comoFunciona: 'Como funciona a fila',
    semTestes: 'Nenhum teste na fila',
    tabela: 'Testes na fila',
    colProjeto: 'Projeto',
    colFila: 'Fila',
    colEstado: 'Estado',
    colHa: 'Há',
    filaGlobal: 'Global',
    filaProjeto: 'Projeto',
    filaBanco: (endereco: string) => `Banco ${endereco}`,
    filaContainer: 'Container',
    filaGeral: 'Geral',
    filaTeto: 'Teto',
    estados: { execucao: 'Em execução', aguardando: 'Aguardando vaga', parado: '⚠ Parado' } as Record<string, string>,
    dicaParado: 'O processo terminou e deixou a vaga presa.',
    progresso: 'Progresso',
    passaramFalharam: (passou: number, falhou: number) => `✓ ${passou} passaram · ⨯ ${falhou} falharam`,
    ultimaSaida: 'Última saída',
    nenhumaAinda: 'nenhuma ainda',
    ultimaLinha: 'Última linha',
    linhasSaida: 'Linhas de saída',
    ondeRoda: 'Onde roda',
    comando: 'Comando',
    pid: 'PID',
    worktree: 'Worktree',
    abrirWorktree: 'Abrir worktree',
    situacao: 'Situação',
    configurarDescricao: 'modo, vagas e teto valem também para quem já espera; o teste em execução não é interrompido',
    campos: {
      modo: 'Modo da fila',
      vagas: 'Vagas',
      vagas_projeto: 'Vagas por projeto',
      teto: 'Teto da máquina',
      processos: 'Processos (--parallel)',
      sem_saida_min: 'Aviso de teste sem saída (min)',
      ram_min: 'RAM mínima livre para iniciar teste (GB)',
      limpar_bancos: 'Apagar os bancos <banco>_test_N depois do teste paralelo do Laravel',
    },
    dicas: {
      global: 'Uma fila única para a máquina inteira: todos os testes, de qualquer projeto, esperam a mesma vez.',
      banco:
        'Uma fila por banco (endereço:porta/banco), compartilhada entre projetos, com 1 teste por vez em cada banco: testes que usam o mesmo banco esperam uns pelos outros; a fila geral (testes sem banco detectado) e as de container são filas à parte. Use quando os projetos dividem o banco de testes.',
      projeto:
        'Cada projeto tem a própria fila (vagas por projeto), independente dos outros; só o teto da máquina limita o total. Use quando cada projeto tem banco de testes próprio.',
      vagas:
        'Testes ao mesmo tempo em cada fila. No modo Por banco, cada banco tem 1 vaga e esta vale para as filas sem banco (fila geral e de container).',
      vagas_projeto: 'Testes ao mesmo tempo em cada projeto. Só vale no modo Por projeto.',
      teto: 'Máximo de testes ao mesmo tempo na máquina, somando todas as filas.',
      processos:
        'Processos em paralelo do teste. Também é o teto das flags de paralelismo que o agente passa (--processes, -n, --maxWorkers): pedido maior é reduzido a este valor.',
      sem_saida_min: 'Minutos sem o teste imprimir nada até o aviso na tela. 0 desliga o aviso.',
      ram_min:
        'Memória livre mínima (GB) para um teste pegar a vaga do teto; cada teste iniciado há menos de 60 s é descontado. 0 = desligado.',
      limpar_bancos:
        'Desligado por padrão. Ligado, a fila acrescenta --drop-databases ao artisan test paralelo (--parallel ou -p; Laravel 9 ou mais novo) e o Laravel apaga as cópias <banco>_test_1, _test_2… que criou, em qualquer banco, para não acumular bancos. O banco principal nunca é tocado.',
    },
  },

  atencao: 'Atenção',
  pool: {
    titulo: 'Pool de agentes',
    resumo: (usadas: number, teto: number, sessoes: number, escolha: string) =>
      `Agentes ${usadas}/${teto || '∞'} · Sessões ${sessoes} · Escritor ${escolha === 'ordem' ? 'pela ordem da tabela' : 'pelo ritmo da cota'}`,
    escolhaOpcoes: { ritmo: 'Ritmo da cota', ordem: 'Ordem da tabela' } as Record<string, string>,
    semContas: 'Nenhuma conta no registro.',
    medirCotas: 'Verificar cotas',
    medindo: 'Verificando…',
    tabela: 'Contas do pool',
    colConta: 'Conta',
    colVagas: 'Vagas',
    colSessoes: 'Sessões',
    col5h: '5h',
    colSemanal: 'Semanal',
    limiteValor: (h5: string, semanal: string) => `5h ${h5} · Semanal ${semanal}`,
    limiteReset: (curtaTs: number | null, longaTs: number | null, agora: number) => {
      if (curtaTs != null && longaTs != null && curtaTs !== longaTs)
        return ` · reset 5h ${dataPt.resetCurto(curtaTs, agora)}, semana ${dataPt.resetCurto(longaTs, agora)}`
      const ts = longaTs ?? curtaTs
      return ts != null ? ` · reset ${dataPt.resetCurto(ts, agora)}` : ''
    },
    percentual: (v: number | null, alerta: boolean) => `${alerta ? '⚠ ' : ''}${pct(v)}`,
    janelasValor: (curta: number | null, longa: number | null) => `5h ${pct(curta)} · semana ${pct(longa)}`,
    reset: 'Reset',
    reset5h: (ts: number, agora: number) => `5h ${dataPt.resetLongo(ts, agora)}`,
    resetSemana: (ts: number, agora: number) => `semana ${dataPt.resetLongo(ts, agora)}`,
    mensal: 'Mensal',
    mensalValor: (usado: number, resetTs: number | null) => (resetTs != null ? `${usado}% · reset ${dataPt.diaMes(resetTs)}` : `${usado}%`),
    creditosReset: 'Créditos de reset',
    creditosResetValor: (n: number, proximoVenceTs: number | null, agora: number) => {
      const base = n === 1 ? '1 disponível' : `${n} disponíveis`
      if (proximoVenceTs == null) return base
      const vence = dataPt.vence(proximoVenceTs, agora)
      return n === 1 ? `${base} · vence ${vence}` : `${base} · o próximo vence ${vence}`
    },
    semLogin: 'sem login',
    semLoginCongelada: 'sem login · o Orca parou de medir: confira o login e atualize a cota no Orca',
    naoConfigurada: 'não configurada nesta máquina',
    motivosNaoConfigurada: textosComuns.pt.motivosNaoConfigurada,
    erroMedida: (detalhe?: string | null) => erroMedida(textosComuns.pt, detalhe),
    vagasDaConta: (usadas: number, vagas: number) => `${usadas}/${vagas || '∞'}`,
    naoUtilizada: 'não utilizada',
    situacao: 'Situação',
    naoUtilizadaDetalhe: 'Não utilizada: continua listada e medida, mas não recebe trabalho nem conta no teto.',
    agente: 'Agente',
    peso: 'Peso',
    pesoDaConta: 'Peso da conta',
    papeis: 'Papéis',
    uso: 'Uso',
    semMedida: 'sem medida',
    aviso: 'Aviso',
    medidaHa: 'Medida há',
    semLeitura: '—',
    problema: 'Problema',
    acao: 'Para resolver',
    medidaAntiga: (min: number) => `Medida antiga: há ${min} min. Rode agent-pool measure antes de confiar nesta cota.`,
    minutos: (n: number) => `${n} min`,
    vagasEmUso: 'Vagas em uso',
    nenhuma: 'nenhuma',
    abrirTerminal: 'Abrir terminal',
    atividades: {
      working: 'trabalhando',
      idle: 'parado',
      waiting: 'aguardando',
      blocked: 'bloqueado',
      done: 'concluído',
      stopped: 'parado',
    } as Record<string, string>,
    vagas: 'Vagas da conta',
    teto: 'Teto da máquina (0 = sem teto)',
    ramMin: 'RAM mínima livre (GB)',
    escolha: 'Escolha do escritor',
    rotulo: 'Conta no Orca',
    naoUtilizar: 'Não utilizar',
    remover: 'Remover do pool',
    confirmarRemocao: (nome: string) => `Remover ${nome} da configuração?`,
    confirmar: 'Confirmar remoção',
    cancelar: 'Cancelar',
    config: 'Diretório de config (CLAUDE_CONFIG_DIR etc.)',
    comandoCli: 'Comando do CLI',
    comandoDaConta: 'Comando do CLI da conta',
    modelo: 'Modelo',
    modeloValor: (id: string, limite: string | null) => `${id} · ${limite ?? 'Geral'}`,
    novaConfig: 'Diretório de config',
    dicas: {
      naoUtilizar: 'A conta continua listada e medida, mas não recebe trabalho nem conta no teto. Desmarque para voltar a usar.',
      modelo:
        'Modelo que o pool manda o agente usar (--model). O limite seguido sai do nome: Fable → limite Fable; no Antigravity, argon → Gemini 4 Argon, flash ou gemini → Gemini Models, claude ou gpt → Claude and GPT models. Vazio = padrão do agente (no Antigravity, gemini-3.8-flash-high).',
      novoComando:
        'Comando que abre o CLI desta conta, por exemplo claude-work ou CLAUDE_CONFIG_DIR=~/.claude-work claude. Informe o comando, o diretório de config ou os dois.',
      novoConfig: 'Pasta de configuração do CLI, por exemplo ~/.claude-work. Informe o diretório de config, o comando ou os dois.',
      vagas: 'Quantos agentes desta conta podem trabalhar ao mesmo tempo. 0 = sem limite próprio (o teto da máquina continua valendo).',
      peso: 'Prioridade na escolha do escritor: multiplica o ritmo da cota. Peso 10 é escolhido bem antes de peso 1 com a mesma folga. Ignorado quando a escolha é Ordem.',
      config:
        'Pasta de configuração do agente (por exemplo CLAUDE_CONFIG_DIR) que separa esta conta das outras do mesmo agente. Vazio = a conta padrão do sistema.',
      teto: 'Máximo de agentes trabalhando ao mesmo tempo na máquina, somando todas as contas. 0 = sem limite.',
      ramMin: 'Memória livre mínima (GB) para reservar uma vaga nova. 0 = desligado.',
      escolha:
        'Ritmo da cota: o escritor é a conta com mais cota sobrando × peso. Ordem da tabela: a primeira conta da tabela do Pool com vaga e cota abaixo do teto.',
    },
    // Do maior para o menor nível de responsabilidade; papel fora da lista vai para o fim.
    ordemPapeis: ['orquestra', 'revisor', 'verificador', 'escritor', 'segunda-opiniao', 'mecanico'],
    nomesPapel: {
      orquestra: 'Orquestra',
      revisor: 'Revisor',
      verificador: 'Verificador',
      escritor: 'Escritor',
      'segunda-opiniao': 'Segunda opinião',
      mecanico: 'Mecânico',
    } as Record<string, string>,
    dicasPapel: {
      escritor: 'Implementa a tarefa: código, testes e commit no worktree.',
      revisor: 'Gate de merge só leitura: revisa comportamento e arquitetura antes de subir.',
      verificador: 'Contraprova só leitura: tenta refutar os achados de uma revisão ou um diagnóstico.',
      mecanico: 'Tarefas mecânicas e conferíveis (fixtures, edição literal, mover por mapa) com modelo menor.',
      'segunda-opiniao': 'Revisão adversarial de outra família de modelo, só leitura, em entregas de alto risco.',
      orquestra: 'Coordena os workers; conta só com este papel nunca é escolhida para trabalho.',
    } as Record<string, string>,
    escolherConta: 'Conta a configurar',
    ordemNaTabela: 'Posição na tabela do Pool (usada quando o escritor é escolhido pela ordem da tabela)',
    subir: 'Subir',
    descer: 'Descer',
    nova: 'Nova conta manual',
    novaNome: 'Nome',
    nomeInvalido: 'Nome inválido: use de 1 a 32 letras minúsculas, números, _ e -.',
    novaCriar: 'Adicionar conta',
  },
  imposicao: {
    titulo: 'Hooks',
    descricao:
      'Os hooks fazem os agentes usar a fila de testes, reservar vaga antes do worker-start e não alterar configurações do pool nem permissões. São obrigatórios: remover um trava o painel em Requisitos até ele ser instalado de novo.',
    estados: { instalado: 'Instalado', ausente: 'Ausente', desatualizado: 'Desatualizado', erro: 'Erro' },
    remover: 'Remover hook',
    reinstalar: 'Reinstalar',
    instalar: 'Instalar hook',
    grava: 'Grava em:',
    indisponivel: 'Não foi possível ler os hooks.',
  },
}

const en: typeof pt = {
  titulo: 'Agent Pool & Test Queue',
  atualizar: 'Refresh',
  atualizando: 'Refreshing…',
  salvar: 'Save',
  descartar: 'Discard',
  gravando: 'Saving…',
  salvo: 'Saved.',
  marcado: 'checked',
  desmarcado: 'unchecked',
  verMais: 'show more',
  verMenos: 'show less',
  nadaAlterado: 'No changes.',
  carregando: 'Loading status',
  semDados: 'No data',
  coletorNaoRespondeu: 'The worker did not respond.',
  coletorFalhou: codigo => `Worker failed (${codigo})`,
  erros: {
    config_vazia: 'Nothing to save',
    agente_invalido: 'Agent without hook support',
    hooks_falhou: 'Could not change the hook',
    instalacao_recusada: 'Install not allowed',
    instalacao_falhou: 'Installation failed',
  },
  codigosConfig: textosComuns.en.codigosConfig,
  codigosTexto: { ...textosComuns.en.errosHook, ...textosComuns.en.outrosCodigos },
  orcaSaiu: n => `orca exited with code ${n}`,
  alertas: {
    config_ilegivel: detalhe => `config.json unreadable: ${detalhe}`,
    orca_indisponivel: 'Orca unavailable: native quota and slot recovery are not updated',
    sem_login: (conta, detalhe) =>
      detalhe === 'orca_congelada'
        ? `${conta}: not signed in, and Orca stopped measuring this account. Check the sign-in in the account's CLI, then refresh usage in Orca (or restart Orca).`
        : `${conta}: not signed in`,
    erro_medida: (conta, detalhe) => `${conta}: ${en.pool.erroMedida(detalhe)}`,
    teste_parado: (pid, onde) => `Stopped test (pid ${pid ?? '?'}) in ${onde}`,
    teste_sem_saida: (pid, onde, min) => `Test with no output for ${min} min (pid ${pid ?? '?'}) in ${onde}`,
  },
  atualizadoEm: 'Updated',
  plugin: 'Plugin',
  orca: 'Orca',
  orcaRodando: 'running',
  orcaForaDoAr: 'unavailable',
  orcaVerificando: 'checking',
  requisitos: {
    titulo: 'Requirements',
    explica:
      'Everything below is required for the plugin to do its job. Nothing is installed until you click: open each item to see what it does and what it will write.',
    obrigatorio: 'Required',
    instalado: 'installed',
    falta: 'missing',
    abrir: 'open to see what it does',
    situacao: 'Status',
    vaiGravar: 'Clicking Install writes to:',
    instalaOrca: 'Orca installs it itself (orca skills install orchestration), in its own skills folder.',
    oQueFaz: {
      orca: 'Orca runs this plugin: the panel, the worker and the agent-pool command use its runtime.',
      orchestration:
        "Orca's own skill that gives agents orca orchestration (worker-start, send, worker_done): the coordinator uses it to start the workers the pool hands out.",
      skill:
        'Teaches agents the flow: reserve a slot with agent-pool writer --reserve before worker-start, hand the reservation to the dispatch with slot swap, run every test with agent-pool test and release the slot at the end. It is a copy in ~/.agents/skills/agent-pool, linked into the skills folder of each agent in your accounts.',
      lancador:
        "The agent-pool command that agents, the skill and the hooks call (writer, slot, test, hook). It is a short script that runs this plugin's CLI with Orca's runtime.",
      hooks:
        'Before shell commands or config edits in Claude Code, Codex, Antigravity (agy) and Gemini CLI, the agent calls agent-pool hook. The hook only reads the call, sends nothing over the network and lets normal work through: it refuses a bare test (such as php artisan test or npm test), telling the agent the queued command; refuses orca orchestration worker-start without a slot reservation; and prevents agents from altering pool configuration or permission/hook files. Before writing, it keeps a copy of the original file in ~/.agents/agent-pool/state/backup/. In Codex, Codex itself asks you to trust the hook the first time.',
    },
    porque: {
      orca: 'Without version 1.4.248 or newer the plugin does not run. Update Orca.',
      orchestration: 'Without it there are no workers for the pool to hand out.',
      skill: 'Without it agents do not know the pool and the queue exist, and nothing goes through them.',
      lancador:
        'Without it nothing in the pool or the queue works for agents. After a plugin or Orca update it becomes outdated and the panel asks you to install it again.',
      hooks:
        "Without them the rules hold only when the agent remembers the skill: a bare test can overload the machine or corrupt another agent's test database, and a worker-start without a reservation goes past the slot limit.",
    },
    instalar: 'Install',
    instalando: 'Installing…',
    verificar: 'Check now',
    verificando: 'Checking…',
    naoVerificados: 'Requirements not checked.',
    instalados: 'Requirements installed. The panel is ready.',
    respostaInvalida: 'Unexpected worker response while installing.',
    leituraInvalida: 'Could not read the requirements again. Refresh to retry.',
    nomes: {
      orca: 'Orca',
      orchestration: 'Orchestration skill',
      skill: 'agent-pool skill',
      lancador: 'agent-pool launcher',
      hooks: 'Agent hooks',
    },
    detalhe: {
      nao_verificado: v => `not verified: ${v}`,
      versao: v => `version ${v}`,
      versao_antiga: v => `version ${v}; update Orca`,
      instalada: 'installed',
      instalada_editada: 'installed (edited by you)',
      nao_instalada: 'not installed',
      desatualizada: 'outdated or missing an agent link',
      sem_origem: 'skill files missing from the plugin',
      instalado: 'installed',
      nao_instalado: 'not installed',
      desatualizado: 'outdated: points to another plugin or Orca version',
      hooks_nenhum: 'no agent with hooks in your accounts',
      situacoes: { instalado: 'installed', ausente: 'missing', desatualizado: 'outdated', erro: 'error' },
    },
  },
  desinstalar: {
    titulo: 'Uninstall',
    explica:
      'Orca does not tell the plugin when it is removed. Before removing the plugin in Settings → Plugins, uninstall here: it takes the hooks out of every agent and account folder and removes the skill (copy and links), the launcher and ~/.agents/agent-pool (configuration, queue, slots and backups). If an agent file cannot be changed, the skill, the launcher and ~/.agents/agent-pool stay; hooks already removed from other files are not put back.',
    botao: 'Uninstall everything',
    confirmar: 'Confirm: remove everything',
    cancelar: 'Cancel',
    removendo: 'Removing…',
    feito: "Everything removed. Now remove the plugin in Orca's Settings → Plugins.",
  },
  dicaLinha: 'Click a row to see details.',
  rodape: {
    estrela: { antes: 'Like Agent Pool? ', link: 'Leave a ⭐ on GitHub', depois: '.' },
    issue: { antes: 'Found a problem or have an idea? ', link: 'Open an issue', depois: '.' },
  },
  configuracoes: {
    titulo: 'Settings',
    descricao: 'Queue, pool, accounts, hooks, installation and panel',
    pendentes: n => (n === 1 ? '1 unsaved change' : `${n} unsaved changes`),
    naoSalvas: n => `${n} unsaved`,
    assuntos: 'Settings sections',
    abas: { fila: 'Queue', pool: 'Pool', contas: 'Accounts', imposicao: 'Hooks', instalacao: 'Installation', painel: 'Panel' },
    contasAbas: { assuntos: 'Account sections', configurar: 'Configure', cadastrar: 'Add' },
    linhas: {
      fila: 'How tests wait for a slot — ~/.agents/agent-pool/config.json',
      pool: 'Machine limits and writer selection — ~/.agents/agent-pool/config.json',
      contas:
        'Slots, weight, roles and account order — ~/.agents/agent-pool/config.json. Orca accounts join automatically, turned off until you enable them; add custom CLIs in the "Add" tab.',
      painel: 'This panel — stored in Orca',
    },
  },
  painel: {
    intervalo: 'Refresh every (seconds)',
    dica: 'The worker collects local data without AI or tokens; shorter intervals increase CPU usage.',
    invalido: (min, max) => `Enter a whole number from ${min} to ${max}.`,
    notificar: 'Notify through the system',
    notificarDica: 'Stopped or silent test, account signed out and quota over the alert.',
  },
  fila: {
    titulo: 'Queued tests',
    explica:
      'Tests wait in queues to avoid overloading the machine. Each queue has slots, and the machine cap limits concurrent tests across all queues.',
    modos: { global: 'Global', banco: 'Per database', projeto: 'Per project' },
    resumo: (execucao, aguardando, teto, modo) => `${execucao} running · ${aguardando} waiting · cap ${teto} · Mode ${modo}`,
    comoFunciona: 'How the queue works',
    semTestes: 'No queued tests',
    tabela: 'Queued tests',
    colProjeto: 'Project',
    colFila: 'Queue',
    colEstado: 'Status',
    colHa: 'Since',
    filaGlobal: 'Global',
    filaProjeto: 'Project',
    filaBanco: endereco => `Database ${endereco}`,
    filaContainer: 'Container',
    filaGeral: 'General',
    filaTeto: 'Cap',
    estados: { execucao: 'Running', aguardando: 'Waiting for a slot', parado: '⚠ Stopped' },
    dicaParado: 'The process ended and left a slot locked.',
    progresso: 'Progress',
    passaramFalharam: (passou, falhou) => `✓ ${passou} passed · ⨯ ${falhou} failed`,
    ultimaSaida: 'Last output',
    nenhumaAinda: 'none yet',
    ultimaLinha: 'Last line',
    linhasSaida: 'Output lines',
    ondeRoda: 'Runs on',
    comando: 'Command',
    pid: 'PID',
    worktree: 'Worktree',
    abrirWorktree: 'Open worktree',
    situacao: 'Status',
    configurarDescricao: 'mode, slots and cap also apply to tests already waiting; a running test is not interrupted',
    campos: {
      modo: 'Queue mode',
      vagas: 'Slots',
      vagas_projeto: 'Slots per project',
      teto: 'Machine cap',
      processos: 'Processes (--parallel)',
      sem_saida_min: 'No-output warning (min)',
      ram_min: 'Minimum free RAM to start a test (GB)',
      limpar_bancos: 'Drop the <database>_test_N databases after a parallel Laravel test',
    },
    dicas: {
      global: 'One queue for the whole machine: tests from every project wait for the same slots.',
      banco:
        'One queue per database (address:port/database), shared by projects, with 1 test at a time per database. Use when projects share a test database. Containers and tests without a database have their own queues.',
      projeto:
        'Each project has its own queue and slots. Only the machine cap limits the total. Use when each project has its own test database.',
      vagas:
        'Concurrent tests in each queue. In Per database mode each database gets 1 slot and this applies to the queues without a database (general and container queues).',
      vagas_projeto: 'Concurrent tests in each project. Only applies in Per project mode.',
      teto: 'Maximum concurrent tests on the machine across all queues.',
      processos:
        'Parallel processes of the test. Also a cap on the parallelism flags an agent passes (--processes, -n, --maxWorkers): a larger request is lowered to this value.',
      sem_saida_min: 'Minutes without the test printing anything before the warning shows. 0 turns the warning off.',
      ram_min:
        'Minimum free memory (GB) for a test to take the machine cap slot; each test started less than 60 s ago is discounted. 0 = disabled.',
      limpar_bancos:
        'Off by default. When on, the queue adds --drop-databases to a parallel artisan test (--parallel or -p; Laravel 9 or newer) and Laravel drops the <database>_test_1, _test_2… copies it created, on any database, so they do not pile up. The main database is never touched.',
    },
  },
  atencao: 'Attention',
  pool: {
    titulo: 'Agent pool',
    resumo: (usadas, teto, sessoes, escolha) =>
      `Agents ${usadas}/${teto || '∞'} · Sessions ${sessoes} · Writer ${escolha === 'ordem' ? 'by table order' : 'by quota pace'}`,
    escolhaOpcoes: { ritmo: 'Quota pace', ordem: 'Table order' },
    semContas: 'No registered accounts.',
    medirCotas: 'Check quotas',
    medindo: 'Checking…',
    tabela: 'Pool accounts',
    colConta: 'Account',
    colVagas: 'Slots',
    colSessoes: 'Sessions',
    col5h: '5h',
    colSemanal: 'Weekly',
    limiteValor: (h5, semanal) => `5h ${h5} · Weekly ${semanal}`,
    limiteReset: (curtaTs, longaTs, agora) => {
      if (curtaTs != null && longaTs != null && curtaTs !== longaTs)
        return ` · reset 5h ${dataEn.resetCurto(curtaTs, agora)}, week ${dataEn.resetCurto(longaTs, agora)}`
      const ts = longaTs ?? curtaTs
      return ts != null ? ` · reset ${dataEn.resetCurto(ts, agora)}` : ''
    },
    percentual: (v, alerta) => `${alerta ? '⚠ ' : ''}${pct(v)}`,
    janelasValor: (curta, longa) => `5h ${pct(curta)} · week ${pct(longa)}`,
    reset: 'Reset',
    reset5h: (ts, agora) => `5h ${dataEn.resetLongo(ts, agora)}`,
    resetSemana: (ts, agora) => `week ${dataEn.resetLongo(ts, agora)}`,
    mensal: 'Monthly',
    mensalValor: (usado, resetTs) => (resetTs != null ? `${usado}% · reset ${dataEn.diaMes(resetTs)}` : `${usado}%`),
    creditosReset: 'Reset credits',
    creditosResetValor: (n, proximoVenceTs, agora) => {
      const base = `${n} available`
      if (proximoVenceTs == null) return base
      const vence = dataEn.vence(proximoVenceTs, agora)
      return n === 1 ? `${base} · expires ${vence}` : `${base} · next expires ${vence}`
    },
    semLogin: 'not signed in',
    semLoginCongelada: 'not signed in · Orca stopped measuring: check the sign-in, then refresh usage in Orca',
    naoConfigurada: 'not set up on this machine',
    motivosNaoConfigurada: textosComuns.en.motivosNaoConfigurada,
    erroMedida: detalhe => erroMedida(textosComuns.en, detalhe),
    vagasDaConta: (usadas, vagas) => `${usadas}/${vagas || '∞'}`,
    naoUtilizada: 'not used',
    situacao: 'Status',
    naoUtilizadaDetalhe: 'Not used: still listed and measured, but receives no work and does not count towards the cap.',
    agente: 'Agent',
    peso: 'Weight',
    pesoDaConta: 'Account weight',
    papeis: 'Roles',
    uso: 'Usage',
    semMedida: 'no measurement',
    aviso: 'Notice',
    medidaHa: 'Measured',
    semLeitura: '—',
    problema: 'Problem',
    acao: 'To resolve',
    medidaAntiga: min => `Old measurement: ${min} min ago. Run agent-pool measure before relying on this quota.`,
    minutos: n => `${n} min`,
    vagasEmUso: 'Slots in use',
    nenhuma: 'none',
    abrirTerminal: 'Open terminal',
    atividades: {
      working: 'working',
      idle: 'idle',
      waiting: 'waiting',
      blocked: 'blocked',
      done: 'done',
      stopped: 'stopped',
    },
    vagas: 'Account slots',
    teto: 'Machine cap (0 = unlimited)',
    ramMin: 'Minimum free RAM (GB)',
    escolha: 'Writer selection',
    rotulo: 'Orca account',
    naoUtilizar: 'Do not use',
    remover: 'Remove from pool',
    confirmarRemocao: nome => `Remove ${nome} from the configuration?`,
    confirmar: 'Confirm removal',
    cancelar: 'Cancel',
    config: 'Config directory (CLAUDE_CONFIG_DIR etc.)',
    comandoCli: 'CLI command',
    comandoDaConta: 'Account CLI command',
    modelo: 'Model',
    modeloValor: (id, limite) => `${id} · ${limite ?? 'General'}`,
    novaConfig: 'Config directory',
    dicas: {
      naoUtilizar:
        'The account stays listed and measured, but receives no work and does not count towards the cap. Uncheck to use it again.',
      modelo:
        'Model the pool tells the agent to use (--model). The followed limit comes from the name: Fable → Fable limit; on Antigravity, argon → Gemini 4 Argon, flash or gemini → Gemini Models, claude or gpt → Claude and GPT models. Empty = the agent default (on Antigravity, gemini-3.8-flash-high).',
      novoComando:
        'Command to open this account, for example claude-work or CLAUDE_CONFIG_DIR=~/.claude-work claude. Provide a command, a config directory, or both.',
      novoConfig: 'CLI configuration folder, for example ~/.claude-work. Provide a config directory, a command, or both.',
      vagas: 'Concurrent agents for this account. 0 = no account limit (the machine cap still applies).',
      peso: 'Writer priority: multiplies quota pace. With equal quota, weight 10 is preferred over weight 1. Ignored in Table order mode.',
      config: 'Agent configuration folder (such as CLAUDE_CONFIG_DIR) that separates accounts. Empty = system default account.',
      teto: 'Maximum concurrent agents across all accounts. 0 = unlimited.',
      ramMin: 'Minimum free memory (GB) to reserve a slot. 0 = disabled.',
      escolha:
        'Quota pace: the account with the most free quota × weight. Table order: the first eligible account with a free slot and quota below the limit.',
    },
    ordemPapeis: ['orquestra', 'revisor', 'verificador', 'escritor', 'segunda-opiniao', 'mecanico'],
    nomesPapel: {
      orquestra: 'Coordinator',
      revisor: 'Reviewer',
      verificador: 'Verifier',
      escritor: 'Writer',
      'segunda-opiniao': 'Second opinion',
      mecanico: 'Mechanic',
    },
    dicasPapel: {
      escritor: 'Implements the task: code, tests and a local worktree commit.',
      revisor: 'Read-only merge gate: reviews behavior and architecture before shipping.',
      verificador: 'Read-only cross-check of review findings or a diagnosis.',
      mecanico: 'Mechanical, verifiable tasks such as fixtures or literal edits, with a smaller model.',
      'segunda-opiniao': 'Read-only adversarial review from a different model family for high-risk changes.',
      orquestra: 'Coordinates workers. An account with only this role is never selected for work.',
    },
    escolherConta: 'Account to configure',
    ordemNaTabela: 'Pool table position (used when selecting writers by table order)',
    subir: 'Move up',
    descer: 'Move down',
    nova: 'New manual account',
    novaNome: 'Name',
    nomeInvalido: 'Invalid name: use 1 to 32 lowercase letters, numbers, _ and -.',
    novaCriar: 'Add account',
  },
  imposicao: {
    titulo: 'Hooks',
    descricao:
      'Hooks make agents use the test queue, reserve a slot before worker-start and not alter pool configuration or permissions. They are required: removing one locks the panel on Requirements until it is installed again.',
    estados: { instalado: 'Installed', ausente: 'Not installed', desatualizado: 'Outdated', erro: 'Error' },
    remover: 'Remove hook',
    reinstalar: 'Reinstall',
    instalar: 'Install hook',
    grava: 'Writes to:',
    indisponivel: 'Could not read the hooks.',
  },
}

export const textosPara = (locale = 'en'): typeof pt => (locale.toLowerCase().startsWith('pt') ? pt : en)
export const t: typeof pt = new Proxy(en, { get: (_alvo, chave: keyof typeof pt) => textosPara(env.locale)[chave] })
