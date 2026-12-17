import { join } from 'node:path'

// Gemini CLI: ~/.gemini/settings.json usa hooks.BeforeTool com timeout em ms e campo name.
export const gemini = {
  agente: 'gemini',
  chaveRaiz: 'hooks',
  chaveEvento: 'BeforeTool',
  pasta: (home: string) => join(home, '.gemini'),
  arquivo: (dir: string) => join(dir, 'settings.json'),
  grupo: (lancador: string) => ({
    matcher: 'run_shell_command|write_file|replace',
    hooks: [{ type: 'command', command: `"${lancador}" hook gemini`, name: 'agent-pool', timeout: 15000 }],
  }),
}
