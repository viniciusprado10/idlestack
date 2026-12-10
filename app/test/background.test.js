// Fase 2 (segundo plano): política pura da bandeja, do X, do início com o Windows e do bloqueio de suspensão.
import { describe, it, expect } from 'vitest';
import {
  CLOSE_DIALOG,
  LOGIN_CONFIRM,
  QUIT_LABEL,
  HIDDEN_ARG,
  PARK_MARGIN,
  PowerGuard,
  TRAY_MAX_ACCOUNTS,
  accountStatusText,
  closeAnswer,
  decideClose,
  isHiddenLaunch,
  legacyLoginItemPaths,
  legacyLoginItemRemovals,
  loginItemSettings,
  needsLoginConfirm,
  offscreenPosition,
  overlapsAnyDisplay,
  PARK_SAFETY,
  parkCorrection,
  trayHiddenNotice,
  runningCount,
  trayMenuModel,
  trayTooltip,
} from '../src/main/background.js';
import { CLOSE_BEHAVIORS, defaults, sanitizeConfig } from '../src/main/config.js';

const A = '123e4567-e89b-42d3-a456-426614174000';
const B = '223e4567-e89b-42d3-a456-426614174000';
const acc = (id, extra = {}) => ({ id, name: id === A ? 'Principal' : 'Alt & Cia', url: 'https://jogo.test/', running: true, ...extra });

describe('config: closeBehavior e startWithWindows', () => {
  it('padrões: perguntar ao fechar; início com o Windows desligado (S24)', () => {
    expect(defaults()).toMatchObject({ closeBehavior: 'ask', startWithWindows: false });
    expect(sanitizeConfig({})).toMatchObject({ closeBehavior: 'ask', startWithWindows: false });
  });
  it('saneamento: só ask/tray/quit; config antigo ganha o padrão', () => {
    expect(sanitizeConfig({ closeBehavior: 'tray' }).closeBehavior).toBe('tray');
    expect(sanitizeConfig({ closeBehavior: 'quit' }).closeBehavior).toBe('quit');
    expect(sanitizeConfig({ closeBehavior: 'minimizar' }).closeBehavior).toBe('ask');
    expect(sanitizeConfig({ startWithWindows: 'sim' }).startWithWindows).toBe(false);
  });
});

describe('fechar no X', () => {
  it('decideClose: saindo sempre fecha; senão segue a configuração', () => {
    expect(decideClose({ closeBehavior: 'ask', quitting: true })).toBe('close');
    expect(decideClose({ closeBehavior: 'tray', quitting: true })).toBe('close');
    expect(decideClose({ closeBehavior: 'ask' })).toBe('ask');
    expect(decideClose({ closeBehavior: 'tray' })).toBe('tray');
    expect(decideClose({ closeBehavior: 'quit' })).toBe('quit');
    expect(decideClose({ closeBehavior: 'outra' })).toBe('ask');
    expect(decideClose({})).toBe('ask');
  });

  it('diálogo: botões na ordem de closeAnswer, Cancelar = cancelId, caixa "lembrar"', () => {
    expect(CLOSE_DIALOG.buttons).toEqual(['Continuar rodando na bandeja', 'Sair (as contas voltam ao abrir de novo)', 'Cancelar']);
    expect(CLOSE_DIALOG.detail).toMatch(/não entra em suspensão/); // B1 (rodada 5): o usuário sabe do bloqueio
    expect(CLOSE_DIALOG.cancelId).toBe(2);
    expect(CLOSE_DIALOG.checkboxLabel).toBe('Lembrar minha escolha');
    expect(Object.isFrozen(CLOSE_DIALOG)).toBe(true);
  });

  it('closeAnswer: ação e o que lembrar', () => {
    expect(closeAnswer(0, false)).toEqual({ action: 'tray', remember: null });
    expect(closeAnswer(0, true)).toEqual({ action: 'tray', remember: 'tray' });
    expect(closeAnswer(1, true)).toEqual({ action: 'quit', remember: 'quit' });
    expect(closeAnswer(2, true)).toEqual({ action: null, remember: null }); // cancelar nunca grava
    expect(closeAnswer(-1, false)).toEqual({ action: null, remember: null });
  });
});

describe('iniciar com o Windows', () => {
  it('sempre com --hidden; ligado só com true', () => {
    expect(loginItemSettings(true)).toEqual({ openAtLogin: true, args: [HIDDEN_ARG], name: 'IdleStack' });
    expect(loginItemSettings(false)).toEqual({ openAtLogin: false, args: ['--hidden'], name: 'IdleStack' });
    // rodada 8: só itens de nome antigo que apontam para um executável da pasta deste app
    const exe = 'C:\\Users\\x\\AppData\\Local\\Programs\\idlex\\IdleStack.exe';
    const items = [
      { name: 'MultiDeck', path: 'C:\\Users\\x\\AppData\\Local\\Programs\\idlex\\MultiDeck.exe' },
      { name: 'meu-deck', path: 'C:\\Outro\\meu-deck.exe' }, // outra pasta: fica
      { name: 'MultiDeck', path: 'C:\\Users\\x\\AppData\\Local\\Programs\\idlex\\malware.exe' }, // outro exe: fica
      { name: 'OutroApp', path: exe }, // outro nome: fica
      { name: 'IdleX', path: 'C:\\Users\\x\\AppData\\Local\\Programs\\idlex\\IdleX.exe' }, // 1.1.0: nome antigo, exe deste app
      { name: 'IdleX', path: 'C:\\Outro\\IdleX.exe' }, // outra pasta: fica
    ];
    expect(legacyLoginItemRemovals(items, exe)).toEqual([
      { openAtLogin: false, name: 'MultiDeck', path: items[0].path },
      { openAtLogin: false, name: 'IdleX', path: items[4].path },
    ]);
    expect(legacyLoginItemRemovals(undefined, exe)).toEqual([]);
    expect(legacyLoginItemRemovals(items, '')).toEqual([]);
    expect(legacyLoginItemPaths(exe)).toContain('C:\\Users\\x\\AppData\\Local\\Programs\\idlex\\electron.exe');
    expect(loginItemSettings('true').openAtLogin).toBe(false);
  });
  it('isHiddenLaunch', () => {
    expect(isHiddenLaunch(['electron.exe', '.', '--hidden'])).toBe(true);
    expect(isHiddenLaunch(['IdleStack.exe'])).toBe(false);
    expect(isHiddenLaunch(null)).toBe(false);
  });
});

describe('janela de estacionamento fora da tela', () => {
  it('à direita do monitor mais à direita + margem, no topo mais alto', () => {
    const displays = [
      { bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      { bounds: { x: 1920, y: -200, width: 2560, height: 1440 } },
      { bounds: { x: -1280, y: 100, width: 1280, height: 1024 } },
    ];
    expect(offscreenPosition(displays)).toEqual({ x: 1920 + 2560 + PARK_MARGIN, y: -200 });
  });
  it('sem lista de telas: ainda fora da tela', () => {
    expect(offscreenPosition([]).x).toBeGreaterThan(5000);
    expect(offscreenPosition(undefined).x).toBeGreaterThan(5000);
  });
});

describe('bandeja', () => {
  it('tooltip: N contas ligadas', () => {
    expect(trayTooltip(0)).toBe('IdleStack: nenhuma conta ligada');
    expect(trayTooltip(1)).toBe('IdleStack: 1 conta ligada');
    expect(trayTooltip(3)).toBe('IdleStack: 3 contas ligadas');
  });

  it('menu: abrir, contas com status, ligar/desligar todas, som, iniciar com o Windows, sair', () => {
    const config = { audioMode: 'all', startWithWindows: true, accounts: [acc(A), acc(B, { running: false })] };
    const { tooltip, items } = trayMenuModel(config, { [A]: { status: 'ok' } });
    expect(tooltip).toBe('IdleStack: 1 conta ligada');
    expect(items[0]).toEqual({ label: 'Abrir IdleStack', action: 'open' });
    const accounts = items.filter((i) => i.action === 'account');
    expect(accounts.map((i) => i.label)).toEqual(['Principal: online', 'Alt && Cia: desligada']); // & escapado
    expect(accounts.map((i) => i.arg)).toEqual([A, B]);
    expect(items.find((i) => i.action === 'start-all')).toMatchObject({ label: 'Ligar todas', enabled: true });
    expect(items.find((i) => i.action === 'stop-all')).toMatchObject({ label: 'Desligar todas', enabled: true });
    const som = items.find((i) => i.label === 'Som');
    expect(som.submenu.map((s) => [s.arg, s.checked])).toEqual([['focused', false], ['all', true], ['none', false]]);
    expect(items.find((i) => i.action === 'login')).toMatchObject({ type: 'checkbox', checked: true });
    expect(items.at(-1)).toEqual({ label: QUIT_LABEL, action: 'quit' }); // I-d (rodada 5)
  });

  it('ligar/desligar todas habilitados conforme o estado', () => {
    const all = trayMenuModel({ accounts: [acc(A), acc(B)] }, {}).items;
    expect(all.find((i) => i.action === 'start-all').enabled).toBe(false);
    const none = trayMenuModel({ accounts: [acc(A, { running: false })] }, {}).items;
    expect(none.find((i) => i.action === 'stop-all').enabled).toBe(false);
    const empty = trayMenuModel({ accounts: [] }, {}).items;
    expect(empty.some((i) => i.label === 'Nenhuma conta')).toBe(true);
  });

  it(`no máximo ${TRAY_MAX_ACCOUNTS} contas listadas`, () => {
    const many = Array.from({ length: 25 }, (_, i) => acc(`${String(i).padStart(8, '0')}-e89b-42d3-a456-426614174000`));
    const items = trayMenuModel({ accounts: many }, {}).items;
    expect(items.filter((i) => i.action === 'account')).toHaveLength(TRAY_MAX_ACCOUNTS);
    expect(items.some((i) => i.label === '… e mais 5')).toBe(true);
  });

  it('status de cada conta', () => {
    expect(accountStatusText(acc(A), { [A]: { status: 'crashed' } })).toBe('caiu');
    expect(accountStatusText(acc(A), {})).toBe('carregando');
    expect(accountStatusText(acc(A, { running: false }), { [A]: { status: 'ok' } })).toBe('desligada');
    expect(runningCount({ accounts: [acc(A), acc(B, { running: false })] })).toBe(1);
    expect(runningCount(null)).toBe(0);
  });
});

describe('PowerGuard (prevent-app-suspension só com conta ligada)', () => {
  it('liga uma vez, desliga uma vez', () => {
    const calls = [];
    let next = 7;
    const g = new PowerGuard({ start: () => (calls.push('start'), next++), stop: (id) => calls.push(`stop ${id}`) });
    expect(g.sync(true)).toBe(true);
    expect(g.sync(true)).toBe(true);
    expect(g.sync(false)).toBe(false);
    expect(g.sync(false)).toBe(false);
    g.sync(true);
    expect(calls).toEqual(['start', 'stop 7', 'start']);
    expect(g.active).toBe(true);
  });
});

describe('auditoria rodada 5', () => {
  const telas = (...bounds) => bounds.map((b) => ({ bounds: b }));
  const um = telas({ x: 0, y: 0, width: 1920, height: 1080 });

  it('M1: overlapsAnyDisplay', () => {
    expect(overlapsAnyDisplay({ x: 2320, y: 0, width: 1280, height: 800 }, um)).toBe(false);
    expect(overlapsAnyDisplay({ x: 1900, y: 0, width: 1280, height: 800 }, um)).toBe(true);
    expect(overlapsAnyDisplay({ x: -1300, y: 0, width: 1280, height: 800 }, telas({ x: -1280, y: 0, width: 1280, height: 1024 }))).toBe(true);
    expect(overlapsAnyDisplay(null, um)).toBe(false);
  });

  it('M1: monitor novo à direita (ou resolução maior) leva a janela de estacionamento para fora de novo', () => {
    const parked = { x: 1920 + PARK_MARGIN, y: 0, width: 1280, height: 800 };
    expect(parkCorrection(parked, um)).toBeNull(); // já no lugar
    // 2º monitor à direita: a janela agora estaria DENTRO dele
    const dois = telas({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 2560, height: 1440 });
    expect(overlapsAnyDisplay(parked, dois)).toBe(true);
    const fix = parkCorrection(parked, dois);
    expect(fix).toEqual({ x: 1920 + 2560 + PARK_MARGIN, y: 0 });
    expect(overlapsAnyDisplay({ ...parked, ...fix }, dois)).toBe(false);
    // resolução maior na mesma tela
    expect(parkCorrection(parked, telas({ x: 0, y: 0, width: 3840, height: 2160 }))).toEqual({ x: 3840 + PARK_MARGIN, y: 0 });
    // monitor removido: continua fora, nada a fazer; 1 px de diferença do DPI também não
    expect(parkCorrection({ ...parked, x: 1920 + 2560 + PARK_MARGIN }, um)).toBeNull();
    expect(parkCorrection({ ...parked, x: parked.x - 1 }, um)).toBeNull();
    // encostada na borda (dentro da folga): corrige
    expect(parkCorrection({ ...parked, x: 1920 + 10 }, um)).toEqual({ x: 1920 + PARK_MARGIN, y: 0 });
    // o Windows a trouxe para a tela
    expect(parkCorrection({ ...parked, x: 100, y: 100 }, um)).toEqual({ x: 1920 + PARK_MARGIN, y: 0 });
    // monitor acima/à esquerda: a janela já está fora; se precisar corrigir, y acompanha o topo mais alto
    const acima = telas({ x: 0, y: 0, width: 1920, height: 1080 }, { x: -1920, y: -500, width: 1920, height: 1080 });
    expect(parkCorrection(parked, acima)).toBeNull();
    expect(parkCorrection({ ...parked, x: 0 }, acima)).toEqual({ x: 1920 + PARK_MARGIN, y: -500 });
    expect(parkCorrection(null, um)).toEqual({ x: 1920 + PARK_MARGIN, y: 0 });
  });

  it('M1: qualquer arranjo de telas → posição corrigida nunca cruza nenhuma tela', () => {
    let seed = 7;
    const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
    for (let i = 0; i < 200; i++) {
      const list = Array.from({ length: 1 + rnd(4) }, () => ({ x: rnd(8000) - 4000, y: rnd(4000) - 2000, width: 800 + rnd(3000), height: 600 + rnd(1600) }));
      const rect = { x: rnd(10000) - 5000, y: rnd(4000) - 2000, width: 320 + rnd(3000), height: 240 + rnd(1600) };
      const fix = parkCorrection(rect, telas(...list)) ?? rect;
      expect(overlapsAnyDisplay({ ...rect, ...fix }, telas(...list), PARK_SAFETY - 1)).toBe(false);
    }
  });

  it('B1: aviso de "continua na bandeja"', () => {
    expect(trayHiddenNotice(0).content).toMatch(/sem contas ligadas/);
    expect(trayHiddenNotice(1).content).toMatch(/com 1 conta ligada/);
    expect(trayHiddenNotice(3).content).toMatch(/com 3 contas ligadas/);
    expect(trayHiddenNotice(-1).content).toMatch(/sem contas ligadas/);
    expect(trayHiddenNotice(2).title).toBe('IdleStack continua aberto');
  });

  it('B4: só ligar (false → true) pede confirmação; diálogo com Cancelar padrão', () => {
    expect(needsLoginConfirm(false, { startWithWindows: true })).toBe(true);
    expect(needsLoginConfirm(undefined, { startWithWindows: true })).toBe(true);
    expect(needsLoginConfirm(true, { startWithWindows: true })).toBe(false);
    expect(needsLoginConfirm(true, { startWithWindows: false })).toBe(false);
    expect(needsLoginConfirm(false, { closeBehavior: 'tray' })).toBe(false);
    expect(LOGIN_CONFIRM.defaultId).toBe(LOGIN_CONFIRM.cancelId);
    expect(LOGIN_CONFIRM.buttons[LOGIN_CONFIRM.cancelId]).toBe('Cancelar');
    expect(Object.isFrozen(LOGIN_CONFIRM)).toBe(true);
  });

  it('I-b: CLOSE_BEHAVIORS é imutável', () => {
    expect(Object.isFrozen(CLOSE_BEHAVIORS)).toBe(true);
    expect(() => CLOSE_BEHAVIORS.push('sumir')).toThrow();
    expect(decideClose({ closeBehavior: 'sumir' })).toBe('ask');
  });
});
