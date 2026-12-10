// Atualização de extensões: decisão da pasta, resposta do updatecheck, agenda 1×/dia, config e IPC.
import { describe, expect, it } from 'vitest';
import { DAY_MS, folderUpdateDecision, newerVersions, parseUpdateCheck, permissionDiff, shouldCheckStore } from '../src/main/extensions/updates.js';
import { checkStoreUpdates, storeUpdateCheckUrl } from '../src/main/extensions/download.js';
import { sanitizeConfig } from '../src/main/config.js';
import { validate } from '../src/main/ipc.js';
import { folderNoteText, pendingUpdateCount, updateSummary } from '../src/shared/extensions-ui.js';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const base = { permissions: ['storage'], optionalPermissions: [], hosts: ['https://jogo.com/*'], optionalHosts: [], danger: [], mainWorld: false };

describe('pasta: aplica sozinho x pendente', () => {
  const dec = (newReport, extra = {}) =>
    folderUpdateDecision({ oldReport: base, newReport, oldHash: 'h1', newHash: 'h2', oldVersion: '1.0', newVersion: '1.0', ...extra });

  it('mesmo hash → nada; só arquivos mudaram → aplica (mesmo sem mudar a versão)', () => {
    expect(dec(base, { newHash: 'h1' }).action).toBe('same');
    expect(dec({ ...base }).action).toBe('apply');
    expect(dec({ ...base, permissions: ['STORAGE'] }).action).toBe('apply'); // maiúsculas não contam
  });

  it('permissão, host, perigo ou world MAIN novos → pendente com o diff', () => {
    const r = dec({ ...base, permissions: ['storage', 'tabs'], hosts: ['https://jogo.com/*', 'https://novo.io/*'] });
    expect(r.action).toBe('review');
    expect(r.diff).toMatchObject({ permissions: ['tabs'], hosts: ['https://novo.io/*'] });
    expect(dec({ ...base, optionalHosts: ['https://x.io/*'] }).action).toBe('review');
    expect(dec({ ...base, danger: ['permissão perigosa: cookies'] }).action).toBe('review');
    expect(dec({ ...base, mainWorld: true }).action).toBe('review');
    expect(dec(base, { newVersion: '0.9' }).diff.danger[0]).toMatch(/mais antiga/);
    expect(folderUpdateDecision({ oldReport: null, newReport: base, oldHash: null, newHash: 'x' }).action).toBe('review');
  });

  it('permissão removida não pede revisão', () => {
    expect(permissionDiff(base, { ...base, permissions: [] })).toEqual({ permissions: [], hosts: [], danger: [], mainWorld: false });
  });
});

describe('loja: resposta do updatecheck', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">
<daystart elapsed_days="7000"/>
<app appid="${A}" status="ok"><updatecheck codebase="https://evil.example/x.crx" status="ok" version="1.2.3"/></app>
<app appid="${B}" status="ok"><updatecheck status="noupdate"/></app>
<app appid="zzz" status="ok"><updatecheck status="ok" version="9"/></app>
<app appid='${'c'.repeat(32)}'><updatecheck status='ok' version='1.0.<script>'/></app></gupdate>`;

  it('só status ok, ID e versão válidos', () => {
    expect([...parseUpdateCheck(xml)]).toEqual([[A, '1.2.3']]);
    expect(parseUpdateCheck('x'.repeat(300 * 1024)).size).toBe(0);
    expect(parseUpdateCheck(null).size).toBe(0);
  });

  it('versões mais novas que as instaladas', () => {
    const found = new Map([[A, '1.2.3'], [B, '2.0']]);
    expect(newerVersions([{ id: A, version: '1.2.2' }, { id: B, version: '2.0' }], found)).toEqual([{ id: A, version: '1.2.3' }]);
  });

  it('URL fixa da loja com x=id&v&uc; consulta sem cookies e sem seguir redirecionamento', async () => {
    const url = storeUpdateCheckUrl([{ id: A, version: '1.0' }], '140.0.1.2');
    expect(url).toBe(`https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion=140.0.1.2&acceptformat=crx3&x=id%3D${A}%26v%3D1.0%26uc`);
    expect(() => storeUpdateCheckUrl([{ id: 'x', version: '1' }])).toThrow();
    const calls = [];
    const ok = async (u, init) => {
      calls.push([u, init]);
      return { status: 200, ok: true, headers: { get: () => null }, arrayBuffer: async () => Buffer.from(xml) };
    };
    const res = await checkStoreUpdates([{ id: A, version: '1.0' }], { fetchImpl: ok, chromeVersion: '140' });
    expect(res.get(A)).toBe('1.2.3');
    expect(calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'manual', cache: 'no-store' });
    const redirect = async () => ({ status: 302, ok: false, headers: { get: () => 'https://evil.example/' } });
    await expect(checkStoreUpdates([{ id: A, version: '1.0' }], { fetchImpl: redirect })).rejects.toThrow(/302/);
    const big = async () => ({ status: 200, ok: true, headers: { get: () => String(10 * 1024 * 1024) } });
    await expect(checkStoreUpdates([{ id: A, version: '1.0' }], { fetchImpl: big })).rejects.toThrow(/grande/);
  });
});

describe('agenda 1×/dia', () => {
  const now = 10 * DAY_MS;
  const on = { enabled: true, hasStore: true, paused: false, now };
  it('respeita opção, extensão da loja, pausa e o intervalo', () => {
    expect(shouldCheckStore({ ...on, lastCheck: null })).toBe(true);
    expect(shouldCheckStore({ ...on, lastCheck: now - DAY_MS + 1000 })).toBe(false);
    expect(shouldCheckStore({ ...on, lastCheck: now - DAY_MS })).toBe(true);
    expect(shouldCheckStore({ ...on, lastCheck: now + DAY_MS })).toBe(true); // relógio voltou
    expect(shouldCheckStore({ ...on, enabled: false, lastCheck: null })).toBe(false);
    expect(shouldCheckStore({ ...on, hasStore: false, lastCheck: null })).toBe(false);
    expect(shouldCheckStore({ ...on, paused: true, lastCheck: null })).toBe(false);
  });
});

describe('config, IPC e UI', () => {
  it('config: origem só absoluta; autoUpdate exige origem; extensionUpdates com padrão ligado', () => {
    const ext = (more) => sanitizeConfig({ extensions: [{ id: A, version: '1.0', ...more }] }).extensions[0];
    expect(ext({ sourcePath: 'C:\\ext\\evo', autoUpdate: true })).toMatchObject({ sourcePath: 'C:\\ext\\evo', autoUpdate: true });
    expect(ext({ sourcePath: 'rel\\evo', autoUpdate: true })).toMatchObject({ sourcePath: null, autoUpdate: false });
    expect(ext({ sourcePath: 'C:\\a\u0000b' }).sourcePath).toBeNull();
    expect(sanitizeConfig({}).extensionUpdates).toEqual({ check: true, lastCheck: null });
    expect(sanitizeConfig({ extensionUpdates: { check: false, lastCheck: 5 } }).extensionUpdates).toEqual({ check: false, lastCheck: 5 });
  });

  it('IPC: a UI nunca manda caminho', () => {
    expect(validate('extensions:update', { id: A, autoUpdate: false })).toEqual({ id: A, autoUpdate: false });
    expect(validate('extensions:update', { id: A, sourcePath: 'C:\\x' })).toEqual({ id: A });
    expect(validate('extensions:applyUpdate', { id: A, confirmDanger: 'sim' })).toEqual({ id: A, confirmDanger: false });
    expect(() => validate('extensions:checkUpdates', { x: 1 })).toThrow();
    expect(validate('settings:update', { extensionUpdates: { check: false } })).toEqual({ extensionUpdates: { check: false } });
  });

  it('textos do diálogo', () => {
    const at = new Date(2026, 11, 10, 9, 5).getTime();
    expect(folderNoteText({ kind: 'updated', at, text: 'C:\\ext\\evo' })).toEqual({ text: 'Atualizada de C:\\ext\\evo às 09:05.', error: false });
    expect(folderNoteText({ kind: 'missing', text: 'a pasta X sumiu' }).error).toBe(true);
    const up = { kind: 'folder', version: '1.1', permissions: ['tabs'], hosts: [], danger: [], mainWorld: false, needsConfirm: false };
    expect(updateSummary(up)).toMatchObject({ title: expect.stringMatching(/pendente — revise/), lines: ['permissão nova: tabs'] });
    expect(pendingUpdateCount({ [A]: { update: up }, [B]: { update: null } })).toBe(1);
  });
});
