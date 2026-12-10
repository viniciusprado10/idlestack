// Rodada 6: alertas, janela lembrada, backup sem credenciais, novos canais de IPC.
import { describe, it, expect } from 'vitest';
import { AlertTracker, attentionIds, attentionTooltip, COOLDOWN_MS, BATCH_MS } from '../src/main/alerts.js';
import { restoreWindowBounds, windowToSave } from '../src/main/window-state.js';
import { buildBackup, parseBackup, planImport, scrubUrl, importDialog, BackupError } from '../src/main/backup.js';
import { sanitizeConfig } from '../src/main/config.js';
import { validate } from '../src/main/ipc.js';
import { trayMenuModel } from '../src/main/background.js';
import { drawAlertLogo, drawLogo } from '../src/main/icon.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const G = '33333333-3333-4333-8333-333333333333';
const cfg = (extra = {}) =>
  sanitizeConfig({
    groups: [{ id: G, name: 'Principais' }],
    accounts: [
      { id: A, name: 'Ana', url: 'https://jogo.example/play?server=2&token=abc#x', groupId: G, color: 'red', zoom: 1.5, fit: false, muted: true, memLimitMB: 1024 },
      { id: B, name: 'Bia', url: 'https://jogo.example/', running: true },
    ],
    extensions: [{ id: 'a'.repeat(32), name: 'Ext', version: '1.0', enabledAccounts: [A] }],
    ...extra,
  });
const st = (a, b) => ({ [A]: { status: a }, [B]: { status: b } });

describe('alertas', () => {
  const names = { [A]: 'Ana', [B]: 'Bia' };
  it('queda avisa depois do agrupamento; volta avisa; cooldown de 5 min por conta', () => {
    const t = new AlertTracker();
    const c = cfg();
    t.observe({ config: c, status: st('ok', 'ok'), now: 0 });
    t.observe({ config: c, status: st('crashed', 'ok'), now: 1000 });
    expect(t.flush({ now: 1000 + BATCH_MS - 1, names })).toBeNull();
    const n = t.flush({ now: 1000 + BATCH_MS, names });
    expect(n).toMatchObject({ title: 'Ana: caiu', accountId: A });
    t.observe({ config: c, status: st('loading', 'ok'), now: 6000 }); // carregando é neutro
    t.observe({ config: c, status: st('ok', 'ok'), now: 7000 });
    expect(t.flush({ now: 20_000, names })).toBeNull(); // dentro do intervalo de 5 min
    expect(t.nextFlushAt()).toBe(1000 + BATCH_MS + COOLDOWN_MS);
    expect(t.flush({ now: 1000 + BATCH_MS + COOLDOWN_MS, names })).toMatchObject({ title: 'Ana: voltou', accountId: A });
  });
  it('várias contas juntas viram um resumo; queda que volta logo não avisa; pausa e desligado não avisam', () => {
    const t = new AlertTracker();
    const c = cfg();
    t.observe({ config: c, status: st('ok', 'ok'), now: 0 });
    t.observe({ config: c, status: st('offline', 'gave-up'), now: 10 });
    const n = t.flush({ now: 10 + BATCH_MS, names });
    expect(n.title).toBe('IdleStack: 2 contas precisam de atenção');
    expect(n.body).toContain('Ana, Bia');
    const t2 = new AlertTracker();
    t2.observe({ config: c, status: st('ok', 'ok'), now: 0 });
    t2.observe({ config: c, status: st('frozen', 'ok'), now: 10 });
    t2.observe({ config: c, status: st('ok', 'ok'), now: 500 });
    expect(t2.flush({ now: 10_000, names })).toBeNull();
    t2.observe({ config: c, status: st('crashed', 'ok'), now: 11_000 });
    t2.observe({ config: c, status: {}, paused: true, now: 11_100 });
    expect(t2.flush({ now: 20_000, names })).toBeNull();
    t2.observe({ config: c, status: st('crashed', 'ok'), now: 21_000 });
    expect(t2.flush({ now: 30_000, names, enabled: false })).toBeNull(); // alertas desligados descartam
  });
  it('atenção: tooltip e ícone da bandeja', () => {
    const c = cfg();
    expect(attentionIds(c, st('offline', 'ok'))).toEqual([A]);
    expect(attentionIds(c, st('offline', 'ok'), true)).toEqual([]);
    expect(attentionTooltip(2)).toBe('IdleStack: 2 precisam de atenção');
    const m = trayMenuModel(c, st('offline', 'frozen'), { attention: 2 });
    expect(m).toMatchObject({ tooltip: 'IdleStack: 2 precisam de atenção', alert: true });
    expect(trayMenuModel(c, {}, { paused: true, attention: 2 }).alert).toBe(false);
    const a = drawAlertLogo(32);
    const plain = drawLogo(32);
    const i = (24 * 32 + 24) * 4; // centro do ponto
    expect(a[i]).toBeGreaterThan(200);
    expect(a[i + 1]).toBeLessThan(120);
    expect(a.slice(0, 64)).toEqual(plain.slice(0, 64)); // resto do ícone igual
  });
});

describe('janela lembrada', () => {
  const primary = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const second = { bounds: { x: 1920, y: 0, width: 1280, height: 1024 }, workArea: { x: 1920, y: 0, width: 1280, height: 984 } };
  it('restaura posição visível e centraliza a que ficou fora das telas', () => {
    expect(restoreWindowBounds({ x: 2000, y: 50, width: 1000, height: 700 }, [primary, second], primary)).toEqual({ x: 2000, y: 50, width: 1000, height: 700, centered: false });
    expect(restoreWindowBounds({ x: 2000, y: 50, width: 1000, height: 700 }, [primary], primary)).toEqual({ x: 460, y: 170, width: 1000, height: 700, centered: true });
    expect(restoreWindowBounds({ x: 100, y: -500, width: 800, height: 600 }, [primary], primary).centered).toBe(true); // barra de título fora
    expect(restoreWindowBounds({ x: null, y: null, width: 5000, height: 5000 }, [primary], primary)).toMatchObject({ x: 0, y: 0, width: 1920, height: 1040 });
  });
  it('grava o retângulo normal; minimizada não grava; config saneia x/y', () => {
    expect(windowToSave({ normalBounds: { x: 1, y: 2, width: 900, height: 600 }, maximized: true })).toEqual({ x: 1, y: 2, width: 900, height: 600, maximized: true });
    expect(windowToSave({ normalBounds: { x: 1, y: 2, width: 900, height: 600 }, minimized: true })).toBeNull();
    expect(sanitizeConfig({ window: { x: 'a', y: 1e9, width: 900, height: 600 } }).window).toEqual({ x: null, y: null, width: 900, height: 600, maximized: false });
  });
});

describe('backup', () => {
  it('exporta sem ids, partições, tokens nem credenciais', () => {
    const c = cfg();
    const b = buildBackup(c, new Date(0));
    const text = JSON.stringify(b);
    expect(text).not.toContain(A);
    expect(text).not.toContain(G);
    expect(text).not.toMatch(/token|acct-|partition|cookie|pendingDeletes|startWithWindows/i);
    expect(b.accounts[0]).toEqual({ name: 'Ana', url: 'https://jogo.example/play?server=2', group: 0, color: 'red', fit: false, zoom: 1.5, muted: true, memLimitMB: 1024, running: true });
    expect(b.extensions).toEqual([{ id: 'a'.repeat(32), name: 'Ext', version: '1.0', accounts: [0] }]);
    expect(scrubUrl('https://u:p@x.example/')).toBeNull();
    expect(scrubUrl('https://x.example/?sessionId=1&lang=pt&apiKey=2')).toBe('https://x.example/?lang=pt');
  });
  it('importa acrescentando contas com ids novos, reaproveita grupo de mesmo nome e liga extensões instaladas', () => {
    const c = cfg();
    const raw = parseBackup(JSON.stringify(buildBackup(c)));
    let n = 0;
    const ids = ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000003'];
    raw.extensions.push({ id: 'b'.repeat(32), name: 'Falta', version: '1', accounts: [1] });
    raw.settings.audioMode = 'all';
    raw.accounts.push({ name: 'Ruim', url: 'javascript:alert(1)' });
    const { config, summary } = planImport(c, raw, () => ids[n++]);
    expect(config.accounts.map((a) => a.id)).toEqual([A, B, ids[0], ids[1]]);
    expect(config.accounts[2]).toMatchObject({ name: 'Ana', groupId: G, color: 'red', zoom: 1.5 });
    expect(config.groups).toHaveLength(1);
    expect(config.audioMode).toBe('all');
    expect(config.extensions[0].enabledAccounts).toEqual([A, ids[0]]);
    expect(summary).toMatchObject({ accounts: 2, skipped: 1, groups: 0, extensionsLinked: 1, missing: ['Falta'] });
    expect(importDialog(summary, 'b.json').detail).toMatch(/SEM login.*partição nova/);
    expect(() => parseBackup('{"format":"outro"}')).toThrow(BackupError);
    expect(() => parseBackup('x')).toThrow(BackupError);
  });
});

describe('IPC da rodada 6', () => {
  it('valida alertas, limpar dados e backup sem dados', () => {
    expect(validate('settings:update', { alerts: { enabled: false, sound: true } })).toEqual({ alerts: { enabled: false, sound: true } });
    expect(() => validate('settings:update', { alerts: { enabled: 'sim', sound: false } })).toThrow();
    expect(() => validate('settings:update', { alerts: { enabled: true } })).toThrow();
    expect(validate('accounts:clearData', { id: A })).toEqual({ id: A });
    expect(() => validate('accounts:clearData', { id: 'x' })).toThrow();
    expect(validate('settings:export', undefined)).toBeNull();
    expect(() => validate('settings:import', { path: 'C:/x.json' })).toThrow(); // a UI nunca manda caminho
  });
});
