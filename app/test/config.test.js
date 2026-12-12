import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AUDIO_MODES,
  ConfigStore,
  MAX_GROUPS,
  MEM_LIMIT_MAX,
  MEM_LIMIT_MIN,
  defaults,
  newAccount,
  newGroup,
  sanitizeConfig,
  sanitizeMemLimit,
  sanitizeUrl,
} from '../src/main/config.js';

describe('sanitizeUrl', () => {
  it('aceita http e https', () => {
    expect(sanitizeUrl('https://jogo.exemplo/app')).toBe('https://jogo.exemplo/app');
    expect(sanitizeUrl(' http://127.0.0.1:8080 ')).toBe('http://127.0.0.1:8080/');
  });
  it('recusa outros esquemas e credenciais na URL', () => {
    for (const bad of ['file:///C:/x', 'javascript:alert(1)', 'data:text/html,x', 'chrome://gpu', 'https://u:p@x.com', 'nada', 42]) {
      expect(sanitizeUrl(bad)).toBeNull();
    }
  });
});

describe('sanitizeConfig', () => {
  it('padrões seguros (S24: não inicia com o Windows)', () => {
    expect(defaults().startWithWindows).toBe(false);
    expect(sanitizeConfig(null)).toEqual(defaults());
  });

  it('descarta contas inválidas e duplicadas', () => {
    const a = newAccount({ name: 'A', url: 'https://a.test' });
    const cfg = sanitizeConfig({
      accounts: [a, a, { id: 'x', url: 'https://b.test' }, { id: a.id.replace(/.$/, '0'), url: 'file:///etc' }],
    });
    expect(cfg.accounts).toHaveLength(1);
    expect(cfg.accounts[0].name).toBe('A');
  });

  it('limita números e textos', () => {
    const a = newAccount({ name: 'x'.repeat(100), url: 'https://a.test' });
    const cfg = sanitizeConfig({ gridColumns: 99, accounts: [{ ...a, zoom: 50 }], focusedId: 'outro' });
    expect(cfg.gridColumns).toBe(8);
    expect(cfg.accounts[0].zoom).toBe(3);
    expect(cfg.accounts[0].name).toHaveLength(40);
    expect(cfg.focusedId).toBeNull();
  });
});

describe('sanitizeConfig: grupos, filtro e som (rodada 2)', () => {
  const G1 = '11111111-1111-4111-8111-111111111111';
  const G2 = '22222222-2222-4222-8222-222222222222';

  it('padrões: sem grupos, filtro null, som da conta em foco', () => {
    const d = defaults();
    expect(d.groups).toEqual([]);
    expect(d.viewGroupId).toBeNull();
    expect(d.audioMode).toBe('focused');
    expect(sanitizeConfig({})).toMatchObject({ groups: [], viewGroupId: null, audioMode: 'focused' });
  });

  it('grupos: id UUID, nome limpo até 30, collapsed booleano, sem duplicados', () => {
    const cfg = sanitizeConfig({
      groups: [
        { id: G1, name: '  Farm\u0007 ' + 'x'.repeat(50), collapsed: 'sim' },
        { id: G1, name: 'duplicado' },
        { id: 'nao-e-uuid', name: 'X' },
        { id: G2, name: '', collapsed: true },
        null,
        'texto',
      ],
    });
    expect(cfg.groups).toHaveLength(2);
    expect(cfg.groups[0].id).toBe(G1);
    expect(cfg.groups[0].name).toHaveLength(30);
    expect(cfg.groups[0].name.startsWith('Farm')).toBe(true);
    expect(cfg.groups[0].collapsed).toBe(false);
    expect(cfg.groups[1]).toEqual({ id: G2, name: 'Grupo 2', collapsed: true });
  });

  it(`grupos: no máximo ${MAX_GROUPS}`, () => {
    const groups = Array.from({ length: 40 }, () => newGroup({ name: 'g' }));
    expect(sanitizeConfig({ groups }).groups).toHaveLength(MAX_GROUPS);
  });

  it('groupId da conta precisa apontar para grupo existente', () => {
    const a = newAccount({ name: 'A', url: 'https://a.test', groupId: G1 });
    const b = newAccount({ name: 'B', url: 'https://b.test', groupId: G2 });
    const c = { ...newAccount({ name: 'C', url: 'https://c.test' }), groupId: 42 };
    const cfg = sanitizeConfig({ groups: [{ id: G1, name: 'Um' }], accounts: [a, b, c] });
    expect(cfg.accounts.map((x) => x.groupId)).toEqual([G1, null, null]);
    expect(newAccount({ name: 'D', url: 'https://d.test' }).groupId).toBeNull();
  });

  it('viewGroupId só se o grupo existir', () => {
    expect(sanitizeConfig({ groups: [{ id: G1, name: 'Um' }], viewGroupId: G1 }).viewGroupId).toBe(G1);
    expect(sanitizeConfig({ groups: [{ id: G1, name: 'Um' }], viewGroupId: G2 }).viewGroupId).toBeNull();
    expect(sanitizeConfig({ viewGroupId: 7 }).viewGroupId).toBeNull();
  });

  it('audioMode só aceita focused/all/none', () => {
    for (const m of AUDIO_MODES) expect(sanitizeConfig({ audioMode: m }).audioMode).toBe(m);
    for (const m of ['ALL', '', null, 1, 'mute']) expect(sanitizeConfig({ audioMode: m }).audioMode).toBe('focused');
  });

  it('grupo sumiu: groupId das contas e viewGroupId caem para null', () => {
    const groups = [{ id: G1, name: 'Um' }];
    const a = newAccount({ name: 'A', url: 'https://a.test', groupId: G1 });
    const cfg = sanitizeConfig({ groups, accounts: [a], viewGroupId: G1 });
    const sem = sanitizeConfig({ ...cfg, groups: [] });
    expect(sem.accounts[0].groupId).toBeNull();
    expect(sem.viewGroupId).toBeNull();
  });
});

describe('ConfigStore', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-'));
  });

  it('grava e relê', () => {
    const s = new ConfigStore(dir);
    s.load();
    s.update((d) => d.accounts.push(newAccount({ name: 'A', url: 'https://a.test' })));
    const s2 = new ConfigStore(dir);
    expect(s2.load().accounts[0].name).toBe('A');
    expect(fs.existsSync(path.join(dir, 'config.json.tmp'))).toBe(false);
  });

  it('recupera do backup quando o principal está corrompido', () => {
    const s = new ConfigStore(dir);
    s.load();
    s.update((d) => d.accounts.push(newAccount({ name: 'A', url: 'https://a.test' })));
    s.update((d) => (d.layout = 'focus')); // cria backup com a conta
    fs.writeFileSync(path.join(dir, 'config.json'), '{quebrado');
    const s2 = new ConfigStore(dir);
    expect(s2.load().accounts).toHaveLength(1);
    expect(fs.readdirSync(dir).some((f) => f.startsWith('config.corrupt-'))).toBe(true);
  });
});

describe('rodada 3: limite de RAM', () => {
  it('padrões: defaultMemLimitMB null; conta sem limite', () => {
    expect(defaults().defaultMemLimitMB).toBeNull();
    expect(newAccount({ name: 'A', url: 'https://a.test' }).memLimitMB).toBeNull();
    expect(newAccount({ name: 'A', url: 'https://a.test', memLimitMB: 1024 }).memLimitMB).toBe(1024);
  });

  it(`sanitizeMemLimit: null ou inteiro ${MEM_LIMIT_MIN}–${MEM_LIMIT_MAX}`, () => {
    expect(sanitizeMemLimit(256)).toBe(256);
    expect(sanitizeMemLimit(16384)).toBe(16384);
    expect(sanitizeMemLimit(767.6)).toBe(768);
    for (const bad of [null, undefined, 0, 255, 16385, -1, NaN, Infinity, '1024', true, {}]) {
      expect(sanitizeMemLimit(bad), String(bad)).toBeNull();
    }
  });

  it('sanitizeConfig limpa memLimitMB das contas e o padrão global', () => {
    const a = newAccount({ name: 'A', url: 'https://a.test' });
    const cfg = sanitizeConfig({ defaultMemLimitMB: 2048, accounts: [{ ...a, memLimitMB: 99 }] });
    expect(cfg.defaultMemLimitMB).toBe(2048);
    expect(cfg.accounts[0].memLimitMB).toBeNull();
    expect(sanitizeConfig({ defaultMemLimitMB: 'muito' }).defaultMemLimitMB).toBeNull();
  });
});

describe('rodada 3: compatibilidade com config.json da rodada 1', () => {
  // formato gravado pela rodada 1: sem groups, viewGroupId, audioMode, fit, pendingDeletes, memLimitMB
  const A = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
  const B = '7a2b3c4d-5e6f-4a70-8b8c-9d0e1f2a3b4c';
  const rodada1 = {
    version: 1,
    layout: 'focus',
    gridColumns: 3,
    focusedId: B,
    startWithWindows: false,
    window: { width: 1600, height: 900, maximized: true },
    accounts: [
      { id: A, name: 'Principal', url: 'https://pokeidle.io/app', running: true, muted: false, zoom: 1.25, color: 'green' },
      { id: B, name: 'Alt', url: 'https://jogo.test/', running: false, muted: true, zoom: 0.75, color: 'red' },
    ],
  };

  // 1.2.0: toda conta de jogo ganha a lista de lives vazia
  const NO_LIVES = { ordered: true, max: null, items: [] };
  it('carrega mantendo contas e layout e ganha os padrões novos; regravar não perde nada', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-r1-'));
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(rodada1, null, 2));
    const s = new ConfigStore(dir);
    const cfg = s.load();
    expect(cfg).toMatchObject({
      layout: 'focus',
      gridColumns: 3,
      focusedId: B,
      startWithWindows: false,
      window: { width: 1600, height: 900, maximized: true },
      // padrões novos
      groups: [],
      viewGroupId: null,
      audioMode: 'focused',
      defaultMemLimitMB: null,
      pendingDeletes: [],
    });
    expect(cfg.accounts).toEqual([
      { ...rodada1.accounts[0], url: 'https://pokeidle.io/app', groupId: null, fit: true, memLimitMB: null, alwaysNormal: false, lives: NO_LIVES },
      { ...rodada1.accounts[1], groupId: null, fit: true, memLimitMB: null, alwaysNormal: false, lives: NO_LIVES },
    ]);
    // ida e volta pelo disco: estável
    s.update(() => {});
    expect(new ConfigStore(dir).load()).toEqual(cfg);
  });
});
