import { describe, it, expect, vi } from 'vitest';
import { CHANNELS, IpcError, isTrustedSender, registerIpc, validate } from '../src/main/ipc.js';

const ID = '123e4567-e89b-42d3-a456-426614174000';

describe('validate (S16)', () => {
  it('recusa canal desconhecido', () => {
    expect(() => validate('shell:open', {})).toThrow(IpcError);
  });
  it('accounts:add exige URL http(s)', () => {
    expect(validate('accounts:add', { name: 'A', url: 'https://a.test' })).toEqual({ name: 'A', url: 'https://a.test/' });
    expect(() => validate('accounts:add', { url: 'file:///C:/' })).toThrow(/http/);
    expect(() => validate('accounts:add', 'texto')).toThrow();
  });
  it('accounts:update só repassa campos conhecidos', () => {
    const out = validate('accounts:update', { id: ID, muted: true, __proto__x: 1, partition: 'persist:outra' });
    expect(out).toEqual({ id: ID, muted: true });
  });
  it('layout:bounds valida ids e números', () => {
    expect(validate('layout:bounds', { [ID]: { x: 1.4, y: 2, width: 300, height: 200 } })).toEqual({
      [ID]: { x: 1, y: 2, width: 300, height: 200 },
    });
    expect(() => validate('layout:bounds', { [ID]: { x: -1, y: 0, width: 1, height: 1 } })).toThrow();
    expect(() => validate('layout:bounds', { nao_e_id: { x: 0, y: 0, width: 1, height: 1 } })).toThrow();
  });
});

describe('validate: canais da rodada 2', () => {
  const G = '22222222-2222-4222-8222-222222222222';

  it('todos os canais novos estão na allowlist', () => {
    for (const c of ['accounts:move', 'groups:add', 'groups:update', 'groups:remove', 'layout:viewGroup', 'settings:update']) {
      expect(CHANNELS).toContain(c);
    }
  });

  it('accounts:update aceita groupId, fit e zoom válidos', () => {
    expect(validate('accounts:update', { id: ID, groupId: G, fit: false, zoom: 1.25 })).toEqual({
      id: ID,
      groupId: G,
      fit: false,
      zoom: 1.25,
    });
    expect(validate('accounts:update', { id: ID, groupId: null })).toEqual({ id: ID, groupId: null });
    expect(validate('accounts:update', { id: ID, zoom: 0.25 }).zoom).toBe(0.25);
    expect(validate('accounts:update', { id: ID, zoom: 3 }).zoom).toBe(3);
    expect(validate('accounts:update', { id: ID, zoom: 1.333333 }).zoom).toBe(1.33);
  });

  it('accounts:update recusa tipos errados', () => {
    const bad = [
      { groupId: 'grupo' },
      { groupId: 5 },
      { fit: 'true' },
      { fit: 1 },
      { zoom: 0.2 },
      { zoom: 3.5 },
      { zoom: '1' },
      { zoom: NaN },
      { zoom: Infinity },
      { muted: 'sim' },
      { running: 1 },
      { name: 42 },
      { color: 'rosa-choque' },
    ];
    for (const extra of bad) expect(() => validate('accounts:update', { id: ID, ...extra }), JSON.stringify(extra)).toThrow(IpcError);
    expect(() => validate('accounts:update', { groupId: null })).toThrow(/id/);
  });

  it('accounts:update ignora campos herdados do protótipo', () => {
    const p = Object.create({ zoom: 99, groupId: 'x' });
    p.id = ID;
    expect(validate('accounts:update', p)).toEqual({ id: ID });
  });

  it('accounts:add aceita groupId opcional', () => {
    expect(validate('accounts:add', { name: 'A', url: 'https://a.test', groupId: G })).toMatchObject({ groupId: G });
    expect(validate('accounts:add', { name: 'A', url: 'https://a.test', groupId: null })).toMatchObject({ groupId: null });
    expect(validate('accounts:add', { name: 'A', url: 'https://a.test' })).not.toHaveProperty('groupId');
    expect(() => validate('accounts:add', { name: 'A', url: 'https://a.test', groupId: 'x' })).toThrow(IpcError);
  });

  it('accounts:move', () => {
    expect(validate('accounts:move', { id: ID, index: 3, extra: 1 })).toEqual({ id: ID, index: 3 });
    expect(validate('accounts:move', { id: ID, index: 0 })).toEqual({ id: ID, index: 0 });
    for (const index of [-1, 1.5, '2', null, undefined, 64, NaN]) {
      expect(() => validate('accounts:move', { id: ID, index }), String(index)).toThrow(IpcError);
    }
    expect(() => validate('accounts:move', { id: 'x', index: 0 })).toThrow(IpcError);
    expect(() => validate('accounts:move', [ID, 0])).toThrow(IpcError);
  });

  it('groups:add', () => {
    expect(validate('groups:add', { name: '  Farm  ', id: G })).toEqual({ name: 'Farm' });
    expect(validate('groups:add', { name: 'x'.repeat(50) }).name).toHaveLength(30);
    for (const name of ['', '   ', '\u0001', 42, null, undefined]) {
      expect(() => validate('groups:add', { name }), String(name)).toThrow(IpcError);
    }
    expect(() => validate('groups:add', 'Farm')).toThrow(IpcError);
  });

  it('groups:update', () => {
    expect(validate('groups:update', { id: G, name: 'Novo', collapsed: true, outro: 1 })).toEqual({
      id: G,
      name: 'Novo',
      collapsed: true,
    });
    expect(validate('groups:update', { id: G })).toEqual({ id: G });
    expect(() => validate('groups:update', { id: 'x', name: 'N' })).toThrow(IpcError);
    expect(() => validate('groups:update', { id: G, collapsed: 'sim' })).toThrow(IpcError);
    expect(() => validate('groups:update', { id: G, name: '' })).toThrow(IpcError);
  });

  it('groups:remove', () => {
    expect(validate('groups:remove', { id: G, cascade: true })).toEqual({ id: G });
    expect(() => validate('groups:remove', { id: 'x' })).toThrow(IpcError);
    expect(() => validate('groups:remove', null)).toThrow(IpcError);
  });

  it('layout:viewGroup', () => {
    expect(validate('layout:viewGroup', { groupId: G })).toEqual({ groupId: G });
    expect(validate('layout:viewGroup', { groupId: null })).toEqual({ groupId: null });
    expect(() => validate('layout:viewGroup', {})).toThrow(IpcError);
    expect(() => validate('layout:viewGroup', { groupId: 'todos' })).toThrow(IpcError);
    expect(() => validate('layout:viewGroup', { groupId: undefined })).toThrow(IpcError);
  });

  it('settings:update', () => {
    for (const audioMode of ['focused', 'all', 'none']) {
      expect(validate('settings:update', { audioMode })).toEqual({ audioMode });
    }
    // fase 2: startWithWindows e closeBehavior passam a ser aceitos; o resto continua descartado
    expect(validate('settings:update', { startWithWindows: true, layout: 'focus' })).toEqual({ startWithWindows: true });
    for (const closeBehavior of ['ask', 'tray', 'quit']) {
      expect(validate('settings:update', { closeBehavior })).toEqual({ closeBehavior });
    }
    expect(() => validate('settings:update', { closeBehavior: 'minimizar' })).toThrow(IpcError);
    expect(() => validate('settings:update', { startWithWindows: 'sim' })).toThrow(IpcError);
    expect(() => validate('settings:update', { audioMode: 'alto' })).toThrow(IpcError);
    expect(() => validate('settings:update', { audioMode: null })).toThrow(IpcError);
    expect(() => validate('settings:update', 'all')).toThrow(IpcError);
  });
});

describe('registerIpc', () => {
  function setup() {
    const handles = {};
    const ipcMain = { handle: (c, fn) => (handles[c] = fn) };
    const ui = { mainFrame: {} };
    const handlers = Object.fromEntries(CHANNELS.map((c) => [c, vi.fn(() => 'ok')]));
    registerIpc(ipcMain, () => ui, handlers);
    return { handles, ui, handlers };
  }

  it('aceita a UI e rejeita qualquer outro remetente (ex.: página de jogo)', async () => {
    const { handles, ui, handlers } = setup();
    expect(await handles['state:get']({ sender: ui, senderFrame: ui.mainFrame })).toEqual({ ok: true, value: 'ok' });
    const jogo = { mainFrame: {} };
    expect(await handles['state:get']({ sender: jogo, senderFrame: jogo.mainFrame })).toMatchObject({ ok: false });
    expect(await handles['state:get']({ sender: ui, senderFrame: {} })).toMatchObject({ ok: false }); // iframe dentro da UI
    expect(handlers['state:get']).toHaveBeenCalledTimes(1);
  });

  it('não vaza detalhes de erros internos', async () => {
    const { handles, ui, handlers } = setup();
    handlers['accounts:reload'].mockImplementation(() => {
      throw new Error('C:\\Users\\segredo');
    });
    const res = await handles['accounts:reload']({ sender: ui, senderFrame: ui.mainFrame }, { id: ID });
    expect(res).toEqual({ ok: false, error: 'erro interno' });
  });

  it('isTrustedSender sem UI = falso', () => {
    expect(isTrustedSender({ sender: {}, senderFrame: {} }, null)).toBe(false);
  });
});

describe('validate: canais da rodada 3', () => {
  it('accounts:optimize está na allowlist e valida id e modo', () => {
    expect(CHANNELS).toContain('accounts:optimize');
    expect(validate('accounts:optimize', { id: ID, mode: 'light', extra: 1 })).toEqual({ id: ID, mode: 'light' });
    expect(validate('accounts:optimize', { id: ID, mode: 'full' })).toEqual({ id: ID, mode: 'full' });
    for (const mode of ['turbo', '', null, undefined, 1, 'LIGHT']) {
      expect(() => validate('accounts:optimize', { id: ID, mode }), String(mode)).toThrow(IpcError);
    }
    expect(() => validate('accounts:optimize', { id: 'x', mode: 'light' })).toThrow(IpcError);
    expect(() => validate('accounts:optimize', null)).toThrow(IpcError);
  });

  it('accounts:update aceita memLimitMB no intervalo ou null', () => {
    expect(validate('accounts:update', { id: ID, memLimitMB: 1024 })).toEqual({ id: ID, memLimitMB: 1024 });
    expect(validate('accounts:update', { id: ID, memLimitMB: null })).toEqual({ id: ID, memLimitMB: null });
    expect(validate('accounts:update', { id: ID, memLimitMB: 256 }).memLimitMB).toBe(256);
    expect(validate('accounts:update', { id: ID, memLimitMB: 16384 }).memLimitMB).toBe(16384);
    expect(validate('accounts:update', { id: ID, memLimitMB: 700.4 }).memLimitMB).toBe(700);
    for (const memLimitMB of [255, 16385, 0, -1, '1024', NaN, Infinity, undefined, true]) {
      expect(() => validate('accounts:update', { id: ID, memLimitMB }), String(memLimitMB)).toThrow(IpcError);
    }
  });

  it('accounts:add aceita memLimitMB opcional (sem ele, herda o padrão no main)', () => {
    const base = { name: 'A', url: 'https://a.test' };
    expect(validate('accounts:add', { ...base, memLimitMB: 512 })).toMatchObject({ memLimitMB: 512 });
    expect(validate('accounts:add', { ...base, memLimitMB: null })).toMatchObject({ memLimitMB: null });
    expect(validate('accounts:add', base)).not.toHaveProperty('memLimitMB');
    expect(validate('accounts:add', { ...base, memLimitMB: undefined })).not.toHaveProperty('memLimitMB');
    expect(() => validate('accounts:add', { ...base, memLimitMB: 100 })).toThrow(IpcError);
  });

  it('settings:update aceita defaultMemLimitMB', () => {
    expect(validate('settings:update', { defaultMemLimitMB: 2048 })).toEqual({ defaultMemLimitMB: 2048 });
    expect(validate('settings:update', { defaultMemLimitMB: null })).toEqual({ defaultMemLimitMB: null });
    expect(validate('settings:update', { audioMode: 'all', defaultMemLimitMB: 512 })).toEqual({ audioMode: 'all', defaultMemLimitMB: 512 });
    expect(() => validate('settings:update', { defaultMemLimitMB: 64 })).toThrow(IpcError);
    expect(() => validate('settings:update', { defaultMemLimitMB: '512' })).toThrow(IpcError);
  });
});
