import { join } from 'node:path'

/** Ferramenta MCP, de qualquer servidor, com nome de teste (grupo 1) ou de execução de comando. */
export const TOOL_MCP =
  /^mcp__.+__(?:((?:run[_-])?tests?)|exec|shell|bash|(?:run|exec|execute)(?:[_-](?:shell|terminal))?[_-](?:command|cmd))$/

export const claude = {
  agente: 'claude',
  pasta: (home: string) => join(home, '.claude'),
  arquivo: (dir: string) => join(dir, 'settings.json'),
  // Com metacaractere o matcher inteiro vira regex sem âncora: sem `^…$`, `Edit` casaria `NotebookEdit`.
  grupo: (lancador: string) => ({
    matcher: `^(?:Bash|PowerShell|Edit|Write)$|${TOOL_MCP.source}`,
    hooks: [{ type: 'command', command: `"${lancador}" hook claude` }],
  }),
}
