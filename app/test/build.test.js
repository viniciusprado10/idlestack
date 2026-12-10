// M3 (auditoria rodada 5): desenvolvimento não depende só de app.isPackaged (nome do executável).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { buildFlagsSource, isDevBuild } from '../src/main/build.js';
import { RELEASE } from '../src/main/build-flags.js';

describe('isDevBuild', () => {
  it('só com RELEASE false, sem empacotar e com o app passado na linha de comando (electron .)', () => {
    expect(isDevBuild({ release: false, isPackaged: false, defaultApp: true })).toBe(true);
  });

  it('app distribuído renomeado para electron.exe: isPackaged false não basta', () => {
    expect(isDevBuild({ release: true, isPackaged: false, defaultApp: undefined })).toBe(false);
    // mesmo sem a constante de build, o executável empacotado nunca define defaultApp
    expect(isDevBuild({ release: false, isPackaged: false, defaultApp: undefined })).toBe(false);
    // e com a constante, nem defaultApp liga
    expect(isDevBuild({ release: true, isPackaged: false, defaultApp: true })).toBe(false);
  });

  it('valores que não são booleanos exatos não ligam o desenvolvimento', () => {
    expect(isDevBuild({ release: 0, isPackaged: false, defaultApp: true })).toBe(false);
    expect(isDevBuild({ release: false, isPackaged: 0, defaultApp: true })).toBe(false);
    expect(isDevBuild({ release: false, isPackaged: false, defaultApp: 1 })).toBe(false);
    expect(isDevBuild({ release: false, isPackaged: true, defaultApp: true })).toBe(false);
  });
});

describe('build-flags.js', () => {
  it('no repositório é o arquivo de desenvolvimento gerado (RELEASE = false)', () => {
    expect(RELEASE).toBe(false);
    expect(fs.readFileSync(new URL('../src/main/build-flags.js', import.meta.url), 'utf8')).toBe(buildFlagsSource(false));
  });

  it('o empacotamento grava RELEASE = true e só aceita booleano', () => {
    expect(buildFlagsSource(true)).toMatch(/^export const RELEASE = true;$/m);
    expect(() => buildFlagsSource('true')).toThrow(TypeError);
  });
});
