// Modo de teste e2e "quieto": janelas fora da tela e sem roubar o foco, NUNCA no app empacotado.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { isDevBuild } from '../src/main/build.js';
import { enableQuietWindows, isQuiet, quietModeEnabled, quietWindowOptions, resetQuietWindows, revealWindow } from '../src/main/quiet.js';

afterEach(() => resetQuietWindows());

describe('quietModeEnabled', () => {
  it('só em desenvolvimento e com MULTIDECK_E2E_HIDDEN=1', () => {
    expect(quietModeEnabled({ dev: true, env: { MULTIDECK_E2E_HIDDEN: '1' } })).toBe(true);
    expect(quietModeEnabled({ dev: false, env: { MULTIDECK_E2E_HIDDEN: '1' } })).toBe(false); // app empacotado: nunca
    expect(quietModeEnabled({ dev: true, env: { MULTIDECK_E2E_HIDDEN: 'true' } })).toBe(false);
    expect(quietModeEnabled({ dev: true, env: {} })).toBe(false);
    expect(quietModeEnabled({ dev: 1, env: { MULTIDECK_E2E_HIDDEN: '1' } })).toBe(false);
    expect(quietModeEnabled({ dev: undefined, env: { MULTIDECK_E2E_HIDDEN: '1' } })).toBe(false);
    expect(quietModeEnabled({ dev: true })).toBe(false);
  });

  it('o app empacotado e renomeado para electron.exe continua sem modo de teste (M3)', () => {
    // isPackaged vira false com o exe renomeado, mas RELEASE (asar) e defaultApp (não definido) seguram
    const dev = isDevBuild({ release: true, isPackaged: false, defaultApp: undefined });
    expect(quietModeEnabled({ dev, env: { MULTIDECK_E2E_HIDDEN: '1' } })).toBe(false);
  });
});

describe('janelas', () => {
  const fakeWin = () => ({ show: vi.fn(), showInactive: vi.fn(), focus: vi.fn(), isDestroyed: () => false });

  it('desligado (padrão e app empacotado): nenhuma opção extra; mostra e foca normalmente', () => {
    expect(isQuiet()).toBe(false);
    expect(quietWindowOptions()).toEqual({});
    const w = fakeWin();
    revealWindow(w, { focus: true });
    expect(w.show).toHaveBeenCalledTimes(1);
    expect(w.focus).toHaveBeenCalledTimes(1);
    expect(w.showInactive).not.toHaveBeenCalled();
  });

  it('ligado: nasce fora da tela, escondida, e aparece sem ativar nem focar', () => {
    enableQuietWindows({ x: 9000.4, y: -10 });
    expect(isQuiet()).toBe(true);
    expect(quietWindowOptions()).toEqual({ x: 9000, y: -10, show: false });
    const w = fakeWin();
    revealWindow(w, { focus: true });
    expect(w.showInactive).toHaveBeenCalledTimes(1);
    expect(w.show).not.toHaveBeenCalled();
    expect(w.focus).not.toHaveBeenCalled();
  });

  it('janela destruída ou ausente: nada acontece', () => {
    expect(() => revealWindow(null)).not.toThrow();
    const w = { ...fakeWin(), isDestroyed: () => true };
    revealWindow(w);
    expect(w.show).not.toHaveBeenCalled();
  });
});
