import { describe, it, expect, vi } from 'vitest';
import {
  contextMenuTemplate,
  effectiveMuted,
  matchShortcut,
  moveItem,
  shortcutTarget,
  visibleRunningIds,
} from '../src/main/behavior.js';

/** Monta um `input` no formato do before-input-event do Electron. */
function key(k, code, mods = {}) {
  return { type: 'keyDown', key: k, code, control: false, meta: false, shift: false, alt: false, isAutoRepeat: false, ...mods };
}
const ctrl = (k, code, mods = {}) => key(k, code, { control: true, ...mods });

describe('matchShortcut', () => {
  it('Ctrl+1…9 (linha de números e teclado numérico)', () => {
    for (let n = 1; n <= 9; n++) {
      expect(matchShortcut(ctrl(String(n), `Digit${n}`))).toEqual({ type: 'focus-index', index: n - 1 });
      expect(matchShortcut(ctrl(String(n), `Numpad${n}`))).toEqual({ type: 'focus-index', index: n - 1 });
    }
    expect(matchShortcut(ctrl('0', 'Digit0'))).toBeNull();
    expect(matchShortcut(key('1', 'Digit1'))).toBeNull(); // sem Ctrl é digitação do jogo
    expect(matchShortcut(ctrl('!', 'Digit1', { shift: true }))).toBeNull();
  });

  it('Cmd vale como Ctrl (macOS)', () => {
    expect(matchShortcut(key('2', 'Digit2', { meta: true }))).toEqual({ type: 'focus-index', index: 1 });
  });

  it('Ctrl+Tab e Ctrl+Shift+Tab', () => {
    expect(matchShortcut(ctrl('Tab', 'Tab'))).toEqual({ type: 'next' });
    expect(matchShortcut(ctrl('Tab', 'Tab', { shift: true }))).toEqual({ type: 'prev' });
    expect(matchShortcut(ctrl('Tab', 'Tab', { isAutoRepeat: true }))).toEqual({ type: 'next' }); // segurar percorre
    expect(matchShortcut(key('Tab', 'Tab'))).toBeNull();
  });

  it('F5, Ctrl+R e Ctrl+Shift+R recarregam; repetição automática é ignorada', () => {
    expect(matchShortcut(key('F5', 'F5'))).toEqual({ type: 'reload' });
    expect(matchShortcut(ctrl('r', 'KeyR'))).toEqual({ type: 'reload' });
    expect(matchShortcut(ctrl('R', 'KeyR', { shift: true }))).toEqual({ type: 'reload' });
    expect(matchShortcut(key('F5', 'F5', { isAutoRepeat: true }))).toBeNull();
    expect(matchShortcut(ctrl('r', 'KeyR', { isAutoRepeat: true }))).toBeNull();
    expect(matchShortcut(key('r', 'KeyR'))).toBeNull();
  });

  it('Ctrl+N abre "Nova conta"', () => {
    expect(matchShortcut(ctrl('n', 'KeyN'))).toEqual({ type: 'open-add' });
    expect(matchShortcut(ctrl('n', 'KeyN', { isAutoRepeat: true }))).toBeNull();
    expect(matchShortcut(ctrl('N', 'KeyN', { shift: true }))).toBeNull();
  });

  it('usa a letra digitada (layout) e cai para o código físico em layouts não latinos', () => {
    expect(matchShortcut(ctrl('n', 'KeyB'))).toEqual({ type: 'open-add' }); // Dvorak: tecla física B escreve n
    expect(matchShortcut(ctrl('b', 'KeyN'))).toBeNull();
    expect(matchShortcut(ctrl('т', 'KeyN'))).toEqual({ type: 'open-add' }); // cirílico
  });

  it('ignora keyUp, Alt/AltGr e entradas estranhas', () => {
    expect(matchShortcut({ ...ctrl('n', 'KeyN'), type: 'keyUp' })).toBeNull();
    expect(matchShortcut(ctrl('n', 'KeyN', { alt: true }))).toBeNull();
    expect(matchShortcut(key('F5', 'F5', { alt: true }))).toBeNull();
    expect(matchShortcut(ctrl('c', 'KeyC'))).toBeNull(); // copiar continua com o jogo
    expect(matchShortcut(null)).toBeNull();
    expect(matchShortcut({})).toBeNull();
    expect(matchShortcut({ type: 'keyDown', control: true })).toBeNull();
  });
});

describe('effectiveMuted', () => {
  const a = { id: 'a', muted: false };
  const b = { id: 'b', muted: false };
  const m = { id: 'm', muted: true };

  it("'focused': só a conta em foco toca", () => {
    const cfg = { audioMode: 'focused', focusedId: 'a' };
    expect(effectiveMuted(a, cfg)).toBe(false);
    expect(effectiveMuted(b, cfg)).toBe(true);
    expect(effectiveMuted({ ...m, id: 'a' }, cfg)).toBe(true); // mudo próprio vence o foco
  });

  it("'all': todas tocam, menos as silenciadas", () => {
    const cfg = { audioMode: 'all', focusedId: 'a' };
    expect(effectiveMuted(a, cfg)).toBe(false);
    expect(effectiveMuted(b, cfg)).toBe(false);
    expect(effectiveMuted(m, cfg)).toBe(true);
  });

  it("'none': nenhuma toca", () => {
    const cfg = { audioMode: 'none', focusedId: 'a' };
    expect(effectiveMuted(a, cfg)).toBe(true);
    expect(effectiveMuted(b, cfg)).toBe(true);
  });

  it('sem foco ou sem modo: padrão "focused"', () => {
    expect(effectiveMuted(a, { focusedId: null, audioMode: 'focused' })).toBe(true);
    expect(effectiveMuted(a, { focusedId: 'a' })).toBe(false);
    expect(effectiveMuted(null, { audioMode: 'all' })).toBe(true);
  });
});

describe('visibleRunningIds e shortcutTarget', () => {
  const G1 = 'g1';
  const G2 = 'g2';
  const config = (extra = {}) => ({
    focusedId: null,
    viewGroupId: null,
    accounts: [
      { id: 'a', running: true, groupId: G1 },
      { id: 'b', running: false, groupId: G1 },
      { id: 'c', running: true, groupId: null },
      { id: 'd', running: true, groupId: G2 },
      { id: 'e', running: true, groupId: G1 },
    ],
    ...extra,
  });

  it('só contas ligadas, na ordem do array, filtradas pelo grupo exibido', () => {
    expect(visibleRunningIds(config())).toEqual(['a', 'c', 'd', 'e']);
    expect(visibleRunningIds(config({ viewGroupId: G1 }))).toEqual(['a', 'e']);
    expect(visibleRunningIds(config({ viewGroupId: 'outro' }))).toEqual([]);
    expect(visibleRunningIds({})).toEqual([]);
  });

  it('Ctrl+N-ésima conta visível', () => {
    expect(shortcutTarget({ type: 'focus-index', index: 0 }, config())).toBe('a');
    expect(shortcutTarget({ type: 'focus-index', index: 1 }, config())).toBe('c'); // b está desligada
    expect(shortcutTarget({ type: 'focus-index', index: 1 }, config({ viewGroupId: G1 }))).toBe('e');
    expect(shortcutTarget({ type: 'focus-index', index: 8 }, config())).toBeNull();
  });

  it('próxima/anterior dão a volta', () => {
    expect(shortcutTarget({ type: 'next' }, config({ focusedId: 'a' }))).toBe('c');
    expect(shortcutTarget({ type: 'next' }, config({ focusedId: 'e' }))).toBe('a');
    expect(shortcutTarget({ type: 'prev' }, config({ focusedId: 'a' }))).toBe('e');
    expect(shortcutTarget({ type: 'prev' }, config({ focusedId: 'c' }))).toBe('a');
  });

  it('foco fora da lista: próxima = primeira, anterior = última', () => {
    expect(shortcutTarget({ type: 'next' }, config({ focusedId: 'b' }))).toBe('a');
    expect(shortcutTarget({ type: 'prev' }, config({ focusedId: null }))).toBe('e');
    expect(shortcutTarget({ type: 'next' }, config({ focusedId: 'd', viewGroupId: G1 }))).toBe('a');
  });

  it('nada visível ou ação sem alvo', () => {
    expect(shortcutTarget({ type: 'next' }, config({ viewGroupId: 'outro' }))).toBeNull();
    expect(shortcutTarget({ type: 'reload' }, config())).toBeNull();
    expect(shortcutTarget(null, config())).toBeNull();
  });
});

describe('moveItem', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const ids = (l) => l.map((x) => x.id).join('');

  it('move para a posição final pedida', () => {
    expect(ids(moveItem(list, 'a', 2))).toBe('bcad');
    expect(ids(moveItem(list, 'd', 0))).toBe('dabc');
    expect(ids(moveItem(list, 'b', 3))).toBe('acdb');
    expect(ids(moveItem(list, 'c', 2))).toBe('abcd');
    expect(ids(list)).toBe('abcd'); // não altera a original
  });

  it('recusa id ou posição inválidos', () => {
    expect(moveItem(list, 'x', 0)).toBeNull();
    expect(moveItem(list, 'a', 4)).toBeNull();
    expect(moveItem(list, 'a', -1)).toBeNull();
    expect(moveItem(list, 'a', 1.5)).toBeNull();
  });
});

describe('contextMenuTemplate', () => {
  function build(over = {}) {
    const actions = Object.fromEntries(['back', 'forward', 'reload', 'copy', 'toggleMute', 'edit', 'clearData', 'optimizeLight', 'optimizeFull'].map((k) => [k, vi.fn()]));
    const items = contextMenuTemplate({ params: { pageURL: 'https://jogo.test/p' }, actions, ...over });
    const byLabel = (l) => items.find((i) => i.label === l);
    return { items, actions, byLabel };
  }

  it('itens na ordem do contrato (sem link)', () => {
    const { items } = build();
    expect(items.map((i) => i.label ?? '—')).toEqual([
      'Voltar',
      'Avançar',
      'Recarregar',
      '—',
      'Copiar endereço da página',
      '—',
      'Otimizar memória',
      'Reiniciar conta (otimização completa)',
      '—',
      'Silenciar',
      'Editar conta…',
      'Limpar dados desta conta…',
    ]);
  });

  it('com link, copia o endereço do link; com página, o da página', () => {
    const { byLabel, actions } = build({ params: { linkURL: 'https://jogo.test/l', pageURL: 'https://jogo.test/p' } });
    byLabel('Copiar endereço do link').click();
    expect(actions.copy).toHaveBeenLastCalledWith('https://jogo.test/l');
    byLabel('Copiar endereço da página').click();
    expect(actions.copy).toHaveBeenLastCalledWith('https://jogo.test/p');
  });

  it('Voltar/Avançar habilitados conforme o histórico; rótulo do som conforme o mudo', () => {
    let t = build();
    expect(t.byLabel('Voltar').enabled).toBe(false);
    expect(t.byLabel('Avançar').enabled).toBe(false);
    t = build({ canGoBack: true, canGoForward: true, muted: true });
    expect(t.byLabel('Voltar').enabled).toBe(true);
    expect(t.byLabel('Avançar').enabled).toBe(true);
    expect(t.byLabel('Ativar som')).toBeTruthy();
    expect(t.byLabel('Silenciar')).toBeUndefined();
  });

  it('cada item chama a ação certa', () => {
    const { byLabel, actions } = build({ canGoBack: true, canGoForward: true });
    const pairs = [
      ['Voltar', 'back'],
      ['Avançar', 'forward'],
      ['Recarregar', 'reload'],
      ['Silenciar', 'toggleMute'],
      ['Editar conta…', 'edit'],
      ['Limpar dados desta conta…', 'clearData'],
      ['Otimizar memória', 'optimizeLight'],
      ['Reiniciar conta (otimização completa)', 'optimizeFull'],
    ];
    for (const [label, action] of pairs) {
      byLabel(label).click();
      expect(actions[action]).toHaveBeenCalledTimes(1);
    }
  });
});
