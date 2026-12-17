import { join } from 'node:path'

// Antigravity (agy): hooks.json em ~/.gemini/config/hooks.json usa objetos nomeados na raiz ("agent-pool").
export const antigravity = {
  agente: 'antigravity',
  chaveRaiz: 'agent-pool',
  pasta: (home: string) => join(home, '.gemini', 'config'),
  arquivo: (dir: string) => join(dir, 'hooks.json'),
  grupo: (lancador: string) => ({
    matcher: 'run_command|write_file|edit_file',
    hooks: [{ type: 'command', command: `"${lancador}" hook antigravity`, timeout: 15 }],
  }),
}
