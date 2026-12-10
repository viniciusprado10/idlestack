// Preload da UI rodando num contexto isolado com um 'electron' falso (sem abrir o Electron).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { CHANNELS } from '../src/main/ipc.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ID = '123e4567-e89b-42d3-a456-426614174000';

function loadPreload() {
  const invoked = [];
  const listeners = new Map();
  let exposed = null;
  const electron = {
    contextBridge: {
      exposeInMainWorld: (name, api) => {
        expect(name).toBe('deck');
        exposed = api;
      },
    },
    ipcRenderer: {
      invoke: async (channel, payload) => {
        invoked.push([channel, payload]);
        return { ok: true, value: { channel } };
      },
      on: (channel, fn) => listeners.set(channel, [...(listeners.get(channel) ?? []), fn]),
      removeListener: (channel, fn) => listeners.set(channel, (listeners.get(channel) ?? []).filter((f) => f !== fn)),
    },
  };
  const code = fs.readFileSync(path.join(here, '../src/preload/ui.cjs'), 'utf8');
  const sandboxRequire = (mod) => {
    if (mod !== 'electron') throw new Error(`o preload não pode carregar ${mod}`);
    return electron;
  };
  vm.runInNewContext(code, { require: sandboxRequire });
  const emit = (channel, data) => (listeners.get(channel) ?? []).forEach((fn) => fn({}, data));
  return { deck: exposed, invoked, listeners, emit };
}

describe('preload da UI (rodada 3)', () => {
  it('optimizeAccount chama accounts:optimize com {id, mode}', async () => {
    const { deck, invoked } = loadPreload();
    await deck.optimizeAccount(ID, 'light');
    await deck.optimizeAccount(ID, 'full');
    expect(invoked).toEqual([
      ['accounts:optimize', { id: ID, mode: 'light' }],
      ['accounts:optimize', { id: ID, mode: 'full' }],
    ]);
  });

  it('onMetrics recebe as amostras e devolve o cancelamento', () => {
    const { deck, emit, listeners } = loadPreload();
    const got = [];
    const off = deck.onMetrics((m) => got.push(m));
    emit('metrics', { at: 1 });
    off();
    emit('metrics', { at: 2 });
    expect(got).toEqual([{ at: 1 }]);
    expect(listeners.get('metrics')).toEqual([]);
  });

  it('todo canal que o preload usa está na allowlist do main', async () => {
    const { deck, invoked } = loadPreload();
    for (const [name, fn] of Object.entries(deck)) {
      if (name.startsWith('on')) continue;
      await fn(ID, 'light').catch(() => {});
    }
    for (const [channel] of invoked) expect(CHANNELS).toContain(channel);
  });
});
