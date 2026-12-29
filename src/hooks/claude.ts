import { join } from 'node:path'

/** `test` e `exec` do servidor MCP do Lerd, direto ou vindo de plugin: rodam a suíte fora do terminal. */
export const TOOL_LERD = /^mcp__(?:lerd|plugin_[\w-]*lerd[\w-]*)__(test|exec)$/

export const claude = {
  agente: 'claude',
  pasta: (home: string) => join(home, '.claude'),
  arquivo: (dir: string) => join(dir, 'settings.json'),
  // Com metacaractere o matcher inteiro vira regex sem âncora: sem `^…$`, `Edit` casaria `NotebookEdit`.
  grupo: (lancador: string) => ({
    matcher: `^(?:Bash|PowerShell|Edit|Write)$|${TOOL_LERD.source}`,
    hooks: [{ type: 'command', command: `"${lancador}" hook claude` }],
  }),
}
