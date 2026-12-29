// Processo filho dos testes de concorrência: roda um comando pela fila e sai com o código dele.

import { appendFileSync, readFileSync } from 'node:fs'
import { rodarNaFila } from '../src/core/fila/rodar.ts'
import { paths } from '../src/core/paths.ts'
import type { ConfigFila } from '../src/core/tipos.ts'

const [home, dir, log, arquivo] = process.argv.slice(2)
// Com SOLTA, o teste só termina depois que o arquivo existir.
const script =
  "const f=require('fs');f.appendFileSync(process.env.LOG,'in\\n');const t=setInterval(()=>{if(process.env.SOLTA&&!f.existsSync(process.env.SOLTA))return;clearInterval(t);setTimeout(()=>f.appendFileSync(process.env.LOG,'out\\n'),400)},20)"
/** Com ATRASO, cada leitura da config deixa uma marca e demora: abre a janela entre ler e publicar. */
const atraso = Number(process.env.ATRASO ?? 0)
/** Com `arquivo`, a config é relida dele a cada volta, como a CLI faz. */
const lerConfig = arquivo
  ? (): ConfigFila => {
      const c = JSON.parse(readFileSync(arquivo, 'utf8'))
      if (atraso) {
        appendFileSync(`${arquivo}.leituras`, '.')
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, atraso)
      }
      return c
    }
  : undefined
const ram = process.env.RAM
const code = await rodarNaFila({
  dir,
  comando: [process.execPath, '-e', script],
  config: lerConfig?.() ?? { modo: 'global', vagas: 1, vagasPorProjeto: 1, teto: 3, processos: 8, esperaMaxS: 30 },
  lerConfig,
  p: paths(home),
  env: { ...process.env, LOG: log },
  ramLivre: ram ? async () => Number(ram) : undefined,
})
process.exit(code)
