// check-security: regras do modo de teste e2e e do M3 não podem ser satisfeitas por comentários (B5, rodada 5).
import { describe, it, expect } from 'vitest';
import { buildFlagsSource } from '../src/main/build.js';
import { checkSources, codeText, loadSources } from '../scripts/check-security.js';

const real = loadSources();
const textOf = (rel) => real.find((f) => f.rel === rel).text;
/** Fontes reais com um arquivo trocado (ou acrescentado). */
const withFile = (rel, text) => [...real.filter((f) => f.rel !== rel), { rel, text }];
const problemsWith = (rel, text) => checkSources(withFile(rel, text));

describe('check-security', () => {
  it('o código atual passa', () => {
    expect(checkSources(real)).toEqual([]);
  });

  it('codeText tira linhas de comentário e comentários no fim da linha', () => {
    expect(codeText('a();\n// b();\n  * c();\nd(); // e();')).toBe('a();\nd();');
  });

  it('B5: enableQuietWindows num comentário não conta como guarda', () => {
    const main = textOf('main/main.js').replace(
      /  if \(QUIET_E2E\) \{\n[\s\S]*?\n  \}\n/,
      '  // if (QUIET_E2E) { enableQuietWindows(\n  const p = offscreenPosition(screen.getAllDisplays());\n    enableQuietWindows({ x: p.x + 4_000, y: p.y });\n',
    );
    expect(problemsWith('main/main.js', main).join('\n')).toMatch(/enableQuietWindows precisa aparecer uma vez, dentro de if \(QUIET_E2E\)/);
  });

  it('B5: a linha do QUIET_E2E só num comentário não vale', () => {
    const main = textOf('main/main.js').replace(
      'const QUIET_E2E = quietModeEnabled({ dev: DEV, env: process.env });',
      '// const QUIET_E2E = quietModeEnabled({ dev: DEV, env: process.env });\nconst QUIET_E2E = process.env.X === "1";',
    );
    expect(problemsWith('main/main.js', main).join('\n')).toMatch(/QUIET_E2E precisa vir de quietModeEnabled/);
  });

  it('B5: MULTIDECK_E2E_HIDDEN fora da expressão de quietModeEnabled é recusado, mesmo com "isPackaged === false" na linha', () => {
    const quiet = textOf('main/quiet.js') + "\nexport const x = process.env.MULTIDECK_E2E_HIDDEN; // isPackaged === false\n";
    expect(problemsWith('main/quiet.js', quiet).join('\n')).toMatch(/modo de teste e2e fora de quietModeEnabled/);
    expect(problemsWith('main/accounts.js', textOf('main/accounts.js') + "\nconst y = process.env.MULTIDECK_E2E_HIDDEN === '1';\n").length).toBeGreaterThan(0);
  });

  it('B5: em quiet.js só a declaração pode ter enableQuietWindows(', () => {
    const quiet = textOf('main/quiet.js') + '\nenableQuietWindows({ x: 0, y: 0 });\n';
    expect(problemsWith('main/quiet.js', quiet).join('\n')).toMatch(/modo de teste e2e ligado fora do main.js/);
  });

  it('M3: app.isPackaged sozinho como guarda é recusado', () => {
    const main = textOf('main/main.js').replace('if (DEV && process.env.MEU_DECK_USER_DATA) {', 'if (!app.isPackaged && process.env.MEU_DECK_USER_DATA) {');
    const out = problemsWith('main/main.js', main).join('\n');
    expect(out).toMatch(/isPackaged\/defaultApp fora de isDevBuild/);
    expect(out).toMatch(/MEU_DECK_USER_DATA só no bloco/);
    expect(problemsWith('main/accounts.js', textOf('main/accounts.js') + '\nif (process.defaultApp) {}\n').join('\n')).toMatch(/fora de isDevBuild/);
  });

  it('M3: a recusa de depuração precisa valer com !DEV', () => {
    const main = textOf('main/main.js').replace('  !DEV &&\n  (DEBUG_SWITCHES', '  RELEASE &&\n  (DEBUG_SWITCHES');
    expect(problemsWith('main/main.js', main).join('\n')).toMatch(/recusa de depuração precisa valer com !DEV/);
  });

  it('M3: build-flags.js calculado (ou com outro valor) é recusado', () => {
    expect(problemsWith('main/build-flags.js', 'export const RELEASE = !process.env.X;\n').join('\n')).toMatch(/build-flags.js/);
    expect(problemsWith('main/build-flags.js', buildFlagsSource(true))).toEqual([]);
  });

  it('M3: DEV redefinido depois é recusado', () => {
    const main = textOf('main/main.js') + '\nglobalThis.x = 1; let y; y = DEV = true;\n';
    expect(problemsWith('main/main.js', main).join('\n')).toMatch(/redefinidos/);
  });
});
