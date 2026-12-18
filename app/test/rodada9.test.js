// Rodada 9: atualização com pergunta (S34), avisos no celular via ntfy (S36) e Pix copia e cola.
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ASSET_HOSTS,
  AppInstaller,
  INSTALLER_ARGS,
  isAllowedAssetUrl,
  parseReleaseAsset,
  parseShaFile,
  spawnInstaller,
  strictVersion,
  updateSources,
} from '../src/main/app-download.js';
import {
  PhoneNotifier,
  RateLimiter,
  accountLabel,
  buildNtfyRequest,
  encodeHeader,
  generateTopic,
  isValidTopic,
  normalizeServer,
  sanitizePhone,
} from '../src/main/notify-ntfy.js';
import { checkSources, loadSources } from '../scripts/check-security.js';
import { validate } from '../src/main/ipc.js';
import { sanitizeConfig } from '../src/main/config.js';
import { PIX_COPIA_E_COLA } from '../src/main/links.js';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const V = '1.2.3';

/** Fetch falso: mapa url → { status, body, location }. Registra as URLs pedidas. */
function fakeFetch(routes) {
  const seen = [];
  const fn = async (url, init) => {
    seen.push(url);
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual' });
    const r = routes[url];
    if (!r) return { status: 404, headers: { get: () => null } };
    const body = Buffer.from(r.body ?? '');
    let sent = false;
    return {
      status: r.status ?? 200,
      headers: { get: (k) => (k === 'location' ? r.location ?? null : null) },
      body: { getReader: () => ({ read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(body) })) }) },
    };
  };
  fn.seen = seen;
  return fn;
}

function releaseRoutes(exe, { shaText = `${sha(exe)}  dist/IdleStack-Setup.exe\n`, digest = `sha256:${sha(exe)}`, size = exe.length } = {}) {
  const s = updateSources(V);
  const cdn = 'https://release-assets.githubusercontent.com/x/IdleStack-Setup.exe?sig=1';
  return {
    [s.api]: { body: JSON.stringify({ tag_name: `v${V}`, assets: [{ name: 'IdleStack-Setup.exe', size, digest }] }) },
    [s.sha]: { body: shaText },
    [s.installer]: { status: 302, location: cdn },
    [cdn]: { body: exe },
  };
}

function installer(fetchImpl, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idlex-r9-'));
  const launched = [];
  const inst = new AppInstaller({ fetchImpl, dir, sourcesFor: (v) => updateSources(v), confirm: async () => true, launch: (f) => launched.push(f), ...extra });
  return { inst, dir, launched };
}

describe('atualização com pergunta (S34)', () => {
  it('versão estrita e URLs montadas do REPO_URL', () => {
    expect(strictVersion('1.0.2')).toBe('1.0.2');
    for (const bad of ['01.0.0', '1.0', '1.0.0-beta', 'v1.0.0', '1.0.0/../x', 1]) expect(() => strictVersion(bad)).toThrow();
    const s = updateSources('1.0.2');
    expect(s.installer).toBe('https://github.com/viniciusprado10/idlestack/releases/download/v1.0.2/IdleStack-Setup.exe');
    expect(s.sha).toBe(`${s.installer}.sha256`);
    expect(s.api).toBe('https://api.github.com/repos/viniciusprado10/idlestack/releases/tags/v1.0.2');
    expect(() => updateSources('1.0.2', { testServer: 'http://evil.test:1' })).toThrow();
    expect(INSTALLER_ARGS).toEqual(['--updated', '/S', '--force-run']);
  });

  it('redirecionamento só para hosts de assets do GitHub, https e porta padrão', () => {
    const s = updateSources(V);
    expect(ASSET_HOSTS).toContain('release-assets.githubusercontent.com');
    expect(isAllowedAssetUrl('https://objects.githubusercontent.com/a', s)).toBe(true);
    for (const bad of ['http://github.com/a', 'https://github.com:8443/a', 'https://evil.githubusercontent.com/a', 'https://u:p@github.com/a', 'https://api.github.com/x', 'nada']) {
      expect(isAllowedAssetUrl(bad, s)).toBe(false);
    }
  });

  it('.sha256 e digest da API', () => {
    const h = 'a'.repeat(64);
    expect(parseShaFile(`${h.toUpperCase()}  dist/IdleStack-Setup.exe\n`)).toBe(h);
    expect(parseShaFile(h)).toBe(h);
    expect(() => parseShaFile(`${h}  outro.exe`)).toThrow();
    expect(() => parseShaFile('abc')).toThrow();
    expect(parseReleaseAsset({ tag_name: 'v1.2.3', assets: [{ name: 'IdleStack-Setup.exe', size: 5, digest: `sha256:${h}` }] }, V)).toEqual({ sha256: h, size: 5 });
    expect(() => parseReleaseAsset({ tag_name: 'v1.2.3', assets: [{ name: 'IdleStack-Setup.exe', size: 5 }] }, V)).toThrow(/SHA-256/);
    expect(() => parseReleaseAsset({ tag_name: 'v1.2.4', assets: [] }, V)).toThrow();
  });

  it('fluxo completo: baixa por redirecionamento permitido, confere, pergunta e lança', async () => {
    const exe = Buffer.from('instalador falso');
    const f = fakeFetch(releaseRoutes(exe));
    const { inst, dir, launched } = installer(f);
    expect(await inst.run(V)).toBe('installing');
    expect(launched).toEqual([path.join(dir, 'IdleStack-Setup.exe')]);
    expect(fs.readFileSync(launched[0])).toEqual(exe);
    expect(inst.info()).toMatchObject({ phase: 'launching', received: exe.length, total: exe.length });
  });

  it('hash que não bate, digest diferente do .sha256, tamanho e redirecionamento estranho → recusa e apaga', async () => {
    const exe = Buffer.from('instalador falso');
    const cases = [
      [releaseRoutes(exe, { shaText: `${'b'.repeat(64)}  IdleStack-Setup.exe`, digest: `sha256:${'b'.repeat(64)}` }), /não bate com o publicado/],
      [releaseRoutes(exe, { digest: `sha256:${'c'.repeat(64)}` }), /não batem/],
      [releaseRoutes(exe, { size: 400 * 1024 * 1024 }), /grande demais/],
      [releaseRoutes(exe, { size: 3 }), /grande demais/],
      [{ ...releaseRoutes(exe), [updateSources(V).installer]: { status: 302, location: 'https://evil.test/x.exe' } }, /não permitido/],
    ];
    for (const [routes, err] of cases) {
      const { inst, dir, launched } = installer(fakeFetch(routes));
      expect(await inst.run(V)).toBe('error');
      expect(inst.info().error).toMatch(err);
      expect(launched).toEqual([]);
      expect(fs.existsSync(dir)).toBe(false);
    }
  });

  it('"Agora não" apaga o arquivo; arquivo trocado depois de conferido não é lançado', async () => {
    const exe = Buffer.from('instalador falso');
    const a = installer(fakeFetch(releaseRoutes(exe)), { confirm: async () => false });
    expect(await a.inst.run(V)).toBe('declined');
    expect(fs.existsSync(a.dir)).toBe(false);
    const b = installer(fakeFetch(releaseRoutes(exe)), { confirm: async () => (fs.writeFileSync(path.join(b.dir, 'IdleStack-Setup.exe'), 'trocado'), true) });
    expect(await b.inst.run(V)).toBe('error');
    expect(b.launched).toEqual([]);
  });

  it('executor: desacoplado com os argumentos fixos; IPC não aceita versão nem URL', () => {
    const calls = [];
    spawnInstaller('C:/t/IdleStack-Setup.exe', (...a) => (calls.push(a), { unref: () => calls.push('unref') }));
    expect(calls[0]).toEqual(['C:/t/IdleStack-Setup.exe', ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: false }]);
    expect(calls[1]).toBe('unref');
    expect(validate('app:installUpdate', {})).toBeNull();
    expect(() => validate('app:installUpdate', { version: '9.9.9' })).toThrow();
  });
});

describe('avisos no celular via ntfy (S36)', () => {
  it('tópico, servidor e tópico gerado', () => {
    expect(isValidTopic('idlex-abc_DEF-1')).toBe(true);
    for (const bad of ['curto', 'a'.repeat(65), 'com espaço1', 'barra/abcde', 'ção12345']) expect(isValidTopic(bad)).toBe(false);
    expect(normalizeServer('https://ntfy.sh')).toBe('https://ntfy.sh');
    expect(normalizeServer('https://meu.servidor:8443/')).toBe('https://meu.servidor:8443');
    for (const bad of ['http://ntfy.sh', 'https://u:p@ntfy.sh', 'https://ntfy.sh/topico', 'https://ntfy.sh?x=1', 'file:///c', '']) expect(normalizeServer(bad)).toBeNull();
    const t = generateTopic();
    expect(t).toMatch(/^idlex-[A-Za-z0-9]{20}$/);
    expect(generateTopic()).not.toBe(t);
  });

  it('requisição: POST no tópico, cabeçalhos do ntfy, acento em RFC 2047, sem quebra de linha', () => {
    const r = buildNtfyRequest({ server: 'https://ntfy.sh', topic: 'idlex-12345678', msg: { title: 'IdleStack: São caiu', body: 'x', tags: 'warning', priority: 'high' } });
    expect(r.url).toBe('https://ntfy.sh/idlex-12345678');
    expect(r.headers).toMatchObject({ Tags: 'warning', Priority: 'high' });
    expect(Buffer.from(r.headers.Title.slice(10, -2), 'base64').toString()).toBe('IdleStack: São caiu');
    expect(encodeHeader('a\r\nX-Evil: 1')).toBe('a  X-Evil: 1');
    expect(() => buildNtfyRequest({ server: 'http://x', topic: 'idlex-12345678', msg: {} })).toThrow();
  });

  it('anonimização, filtro de eventos, limite de taxa e pausa', async () => {
    const cfg = {
      accounts: [{ id: 'a', name: 'Principal' }, { id: 'b', name: 'Alt\nX' }],
      phone: { enabled: true, server: 'https://ntfy.sh', topic: 'idlex-12345678', hideNames: false, events: { up: false } },
    };
    expect(accountLabel(cfg, 'b', false)).toBe('Alt X');
    expect(accountLabel(cfg, 'b', true)).toBe('Conta 2');
    const sent = [];
    let now = 0;
    let paused = false;
    const n = new PhoneNotifier({ post: async (r) => (sent.push(r), 200), getConfig: () => cfg, isPaused: () => paused, now: () => now });
    expect(await n.notify([{ id: 'a', kind: 'down', status: 'crashed' }, { id: 'a', kind: 'up', status: 'ok' }])).toBe(1);
    expect(sent[0].headers.Title).toBe('IdleStack: Principal caiu');
    expect(JSON.stringify(sent[0])).not.toMatch(/https?:\/\/(?!ntfy\.sh)/);
    expect(await n.notify([{ id: 'a', kind: 'down', status: 'crashed' }])).toBe(0); // mesma conta/evento em 5 min
    cfg.phone.hideNames = true;
    expect(await n.notify([{ id: 'a', kind: 'down', status: 'frozen' }])).toBe(1);
    expect(sent[1].headers.Title).toBe('IdleStack: Conta 1 travou');
    now = 5 * 60_000;
    paused = true;
    expect(await n.notify([{ id: 'a', kind: 'down', status: 'crashed' }])).toBe(0);
    await expect(n.test({ server: 'https://ntfy.sh', topic: 'idlex-12345678' })).rejects.toThrow(/pausado/);
    const lim = new RateLimiter();
    let ok = 0;
    for (let i = 0; i < 40; i++) if (lim.allow(`k${i}`, i)) ok++;
    expect(ok).toBe(30);
    expect(lim.allow('novo', 3_600_100)).toBe(true); // a janela de 1 h passou
  });

  it('config e IPC: desligado por padrão; ligado exige tópico; teste valida servidor/tópico', () => {
    expect(sanitizeConfig({}).phone).toMatchObject({ enabled: false, server: 'https://ntfy.sh', topic: '' });
    expect(sanitizePhone({ enabled: true, topic: 'x' }).enabled).toBe(false);
    const ev = { crashed: true, frozen: true, offline: false, 'gave-up': true, up: true };
    const phone = { enabled: true, server: 'https://ntfy.sh', topic: 'idlex-12345678', hideNames: true, events: ev };
    expect(validate('settings:update', { phone })).toEqual({ phone: { ...phone, events: { ...ev, reloaded: true } } }); // 1.3.6: aviso novo ausente = ligado
    expect(validate('settings:update', { phone: { ...phone, events: { ...ev, reloaded: false } } }).phone.events.reloaded).toBe(false);
    expect(() => validate('settings:update', { phone: { ...phone, events: { ...ev, reloaded: 'sim' } } })).toThrow(/reloaded/);
    expect(() => validate('settings:update', { phone: { ...phone, topic: '' } })).toThrow(/tópico/);
    expect(validate('settings:update', { phone: { ...phone, enabled: false, topic: '' } }).phone.topic).toBe('');
    expect(() => validate('settings:update', { phone: { ...phone, server: 'http://ntfy.sh' } })).toThrow(/servidor/);
    expect(() => validate('ntfy:test', { server: 'https://ntfy.sh', topic: 'a b' })).toThrow();
    expect(validate('ntfy:copyTopic', { topic: 'idlex-12345678' })).toEqual({ topic: 'idlex-12345678' });
  });
});

describe('check-security da rodada 9 e Pix', () => {
  it('rede/execução fora do lugar é recusada', () => {
    const real = loadSources();
    const add = (rel, text) => checkSources([...real.filter((f) => f.rel !== rel), { rel, text }]).join('\n');
    expect(checkSources(real)).toEqual([]);
    expect(add('main/outro.js', "import { spawn } from 'node:child_process';\n")).toMatch(/S34/);
    expect(add('main/outro.js', "const h = 'objects.githubusercontent.com';\n")).toMatch(/S34/);
    expect(add('main/outro.js', 'x = ntfyPoster(net, ses);\n')).toMatch(/S36/);
    expect(add('main/outro.js', "const u = 'https://ntfy.sh/x';\n")).toMatch(/S36/);
    expect(add('main/outro.js', 'const s = process.env.IDLEX_E2E_NTFY_SERVER;\n')).toMatch(/S18/);
    const ntfy = real.find((f) => f.rel === 'main/notify-ntfy.js').text.replace("redirect: 'error'", "redirect: 'follow'");
    expect(add('main/notify-ntfy.js', ntfy)).toMatch(/S36/);
    const main = real.find((f) => f.rel === 'main/main.js').text.replace('        return;\n      }\n      app.once', '      }\n      app.once');
    expect(add('main/main.js', main)).toMatch(/spawnInstaller só depois/);
  });

  it('Pix copia e cola é o mesmo do site e o QR do app é o do site', () => {
    const site = fs.readFileSync(new URL('../../site/index.html', import.meta.url), 'utf8');
    expect(site).toContain(`data-cc="${PIX_COPIA_E_COLA}"`);
    expect(fs.readFileSync(new URL('../src/assets/pix-qr.svg', import.meta.url))).toEqual(fs.readFileSync(new URL('../../site/pix-qr.svg', import.meta.url)));
    expect(validate('app:copyPixCode', {})).toBeNull();
  });
});
