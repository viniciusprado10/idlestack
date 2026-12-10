// Evo Assistente (extensoes/evo-assistente) dentro do MultiDeck, contra um JOGO FALSO local: página + servidor
// WebSocket em 127.0.0.1 falando Engine.IO 4 / Socket.IO no formato descrito em docs/jogos/evolution-idle.md.
// Todos os dados (espécies, zonas, token) são FICTÍCIOS. O manifest real não muda: o teste gera uma cópia com o
// host local.
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');
const EXT = path.join(appDir, '..', 'extensoes', 'evo-assistente');
const TOKEN = `TOKEN-E2E-${crypto.randomBytes(12).toString('hex')}`;

// ---------- jogo falso ----------

const LOGIN_OK = {
  session_token: TOKEN,
  player: {
    name: 'tamer_e2e',
    zone_id: 'primary_village',
    party: {
      active_index: 0,
      members: [
        { species_name: 'Vacimon', level: 35, rarity: 'lendario', rarity_bonus: 1.245, base_roll: 0, prismatic: false, traits: [{ t: 'atk', v: 5 }], max_hp: 900, atk: 120, def_: 80, spd: 30, xp: 1, xp_to_next: 100, attribute: 'Vaccine' },
        { species_name: 'Datamon', level: 33, rarity: 'comum', rarity_bonus: 1.02, max_hp: 300, atk: 40, def_: 30, spd: 12 },
      ],
    },
    storage: { max_slots: 30, slots: [{ species_name: 'Viramon', level: 50, rarity: 'epico', rarity_bonus: 1.18, max_hp: 1500, atk: 200, def_: 150, spd: 40 }] },
  },
  zone: { id: 'primary_village', safe: true },
  wilds: [],
};

const MERCADO = {
  listings: [
    { id: 'L1', kind: 'digimon', species: 'Raromon', level: 1, rarity: 'lendario', rarity_bonus: 1.249, traits: [{ t: 'hp', v: 5 }, { t: 'atk', v: 4 }], unit_price: 900, currency: 'bits' },
    { id: 'L2', kind: 'digimon', species: 'Comumon', level: 1, rarity: 'comum', rarity_bonus: 1.01, unit_price: 50, currency: 'bits' },
    { id: 'L3', kind: 'item', item_id: 'carne', unit_price: 5, currency: 'bits', qty: 10 },
  ],
  total: 3,
  offset: 0,
};

const PAGINA = `<!doctype html><html><head><meta charset="utf-8"><title>Jogo falso</title></head><body>
<h1>Jogo idle de teste (falso)</h1><div id="log"></div>
<div class="hnt-hunts">
  <article class="hnt-hunt"><div class="hnt-hunt__txt"><h3><span class="hnt-dif">B</span>Virulo<span class="hnt-stage">Rookie</span></h3>
    <div class="hnt-hunt__meta"><span class="hnt-where">Floresta Teste · Lv 30-38</span></div></div>
    <button class="hnt-btn" type="button" data-act="go" data-zone="caca_virulo"><span>IR</span></button></article>
  <article class="hnt-hunt"><div class="hnt-hunt__txt"><h3>Datulo</h3>
    <div class="hnt-hunt__meta"><span class="hnt-where">Floresta Teste · Lv 30-38</span></div></div>
    <button class="hnt-btn" type="button" data-act="go" data-zone="caca_datulo"><span>IR</span></button></article>
  <article class="hnt-hunt"><div class="hnt-hunt__txt"><h3>Área Alta</h3>
    <div class="hnt-hunt__meta"><span class="hnt-where">Lv 60-80</span></div></div>
    <button class="hnt-btn" type="button" data-act="go" data-zone="area_alta"><span>IR</span></button></article>
  <article class="hnt-hunt"><div class="hnt-hunt__txt"><h3>Área Baixa</h3>
    <div class="hnt-hunt__meta"><span class="hnt-where">Lv 1-10</span></div></div>
    <button class="hnt-btn" type="button" data-act="go" data-zone="area_baixa"><span>IR</span></button></article>
</div>
<script src="/jogo.js"></script></body></html>`;

// Cliente falso: captura o construtor WebSocket ao carregar (como as bibliotecas fazem) e fala Engine.IO.
const CLIENTE = `
const WS = window.WebSocket;
let zonaSegura = true;
const log = (t) => { const p = document.createElement('p'); p.textContent = t; document.getElementById('log').append(p); };
const cfg = () => JSON.parse(localStorage.getItem('digimon_farm_cfg') || '{"enabled":false}');
const ws = new WS('ws://' + location.host + '/socket.io/?EIO=4&transport=websocket');
window.__ws = ws;
ws.onmessage = (ev) => {
  const d = ev.data;
  if (d[0] === '0') return ws.send('40');
  if (d === '2') return ws.send('3');
  if (d.startsWith('40')) return ws.send('42' + JSON.stringify(['login', { name: 'tamer_e2e', token: localStorage.getItem('digimon_session_token') || '' }]));
  if (!d.startsWith('42')) return;
  const [nome, dados] = JSON.parse(d.slice(2));
  if (nome === 'login_ok') { localStorage.setItem('digimon_session_token', dados.session_token); zonaSegura = !!dados.zone.safe; log('login ok'); }
  if (nome === 'zone_changed') { zonaSegura = !!dados.zone.safe; log('zona: ' + dados.player.zone_id); }
};
window.addEventListener('keydown', (ev) => {
  if (ev.keyCode !== 70) return;
  if (zonaSegura) return log('zona segura: sem Auto-Farm');
  const c = cfg(); c.enabled = !c.enabled; localStorage.setItem('digimon_farm_cfg', JSON.stringify(c));
  log('Auto-Farm ' + (c.enabled ? 'LIGADO' : 'DESLIGADO'));
});
window.buscarMercado = () => ws.send('42' + JSON.stringify(['market_search', { kind: 'digimon', q: '', scope: 'global', offset: 0, req: 1 }]));
`;

function quadro(texto) {
  const dados = Buffer.from(texto);
  const n = dados.length;
  const cab = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([cab, dados]);
}

/** Lê quadros de texto mascarados do cliente (o suficiente para o teste). */
function leitor(aoTexto) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let pos = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); pos = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); pos = 10; }
      const mascarado = (buf[1] & 0x80) !== 0;
      const fim = pos + (mascarado ? 4 : 0) + len;
      if (buf.length < fim) return;
      const mask = mascarado ? buf.subarray(pos, pos + 4) : null;
      const corpo = Buffer.from(buf.subarray(fim - len, fim));
      if (mask) for (let i = 0; i < corpo.length; i++) corpo[i] ^= mask[i & 3];
      buf = buf.subarray(fim);
      if (op === 1) aoTexto(corpo.toString('utf8'));
    }
  };
}

const WIKI = { vacimon: ['Vacimon', 'Rookie', 'Vaccine', 'Fogo'], datamon: ['Datamon', 'Rookie', 'Data', 'Água'], viramon: ['Viramon', 'Rookie', 'Virus', 'Trevas'], virulo: ['Virulo', 'Rookie', 'Virus', 'Trevas'], datulo: ['Datulo', 'Rookie', 'Data', 'Terra'] };
const WIKI_LISTA = Object.entries(WIKI)
  .map(([slug, [n, st, at]]) => `<div data-stage="${st}" data-attr="${at}" data-name="${n}"><a class="card" href="/wiki/digimon/${slug}"><b>${n}</b></a></div>`)
  .join('');
const wikiDetalhe = (slug) => {
  const w = WIKI[slug];
  return w ? `<h1>${w[0]}</h1><span class="chip chip-stage" data-k="${w[1]}">${w[1]}</span><span class="chip chip-attr" data-k="${w[2]}"><i class="chip-ic"></i>${w[2]}</span><span class="chip chip-element" data-k="x"><i class="chip-ic"></i>${w[3]}</span>` : '<p>não achei</p>';
};

// regras das caçadas FICTÍCIAS no formato da wiki: catálogo gerado sem abrir a janela do jogo
const WIKI_CACADAS =
  '<table class="tbl"><thead><tr><th>Estágio</th><th>Bloco de nível</th></tr></thead><tbody><tr><td>Rookie</td><td>21–40</td></tr></tbody></table>';

let server;
let port;
const pedidos = []; // caminhos HTTP/WS que chegaram ao servidor
const recebidos = []; // pacotes Socket.IO enviados pelos clientes

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    pedidos.push(req.url);
    if (req.url === '/jogo.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      return res.end(CLIENTE);
    }
    if (req.url.startsWith('/jogo/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(PAGINA);
    }
    // wiki pública FICTÍCIA no formato da wiki do jogo
    if (req.url === '/wiki/digimon' || req.url.startsWith('/wiki/digimon/') || req.url === '/wiki/sistemas/cacadas') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(req.url === '/wiki/digimon' ? WIKI_LISTA : req.url === '/wiki/sistemas/cacadas' ? WIKI_CACADAS : wikiDetalhe(req.url.slice(14)));
    }
    res.writeHead(404);
    res.end();
  });
  server.on('upgrade', (req, socket) => {
    pedidos.push(req.url);
    socket.on('error', () => {});
    if (!req.url.startsWith('/socket.io/?EIO=4&transport=websocket')) return socket.destroy();
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const enviar = (t) => socket.write(quadro(t));
    const evento = (nome, dados) => enviar(`42${JSON.stringify([nome, dados])}`);
    enviar(`0${JSON.stringify({ sid: crypto.randomUUID(), upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1e6 })}`);
    socket.on(
      'data',
      leitor((t) => {
        if (t === '40') return enviar(`40${JSON.stringify({ sid: crypto.randomUUID() })}`);
        if (!t.startsWith('42')) return;
        recebidos.push(t);
        const [nome, dados] = JSON.parse(t.slice(2));
        if (nome === 'login') evento('login_ok', LOGIN_OK);
        if (nome === 'change_zone') {
          evento('zone_changed', { player: { zone_id: dados.zone_id }, zone: { id: dados.zone_id, safe: false }, wilds: [{ uid: 1, species: 'Virulo', level: 33, hp: 10, max_hp: 10, x: 1, y: 1 }] });
        }
        if (nome === 'market_search') evento('market_results', MERCADO);
      }),
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
test.afterAll(() => server?.close());

// ---------- MultiDeck ----------

/** Cópia da extensão com o host do jogo falso (o manifest real fica intacto). */
function variacaoDeTeste() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-e2e-evo-'));
  fs.cpSync(EXT, dir, { recursive: true });
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  m.host_permissions = ['http://127.0.0.1/*'];
  for (const cs of m.content_scripts) cs.matches = ['http://127.0.0.1/*'];
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m, null, 2));
  return dir;
}

async function launch() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-e2e-evo-data-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  return { app, win };
}

const okCount = (win) => win.evaluate(() => window.deck.getState().then((s) => Object.values(s.status).filter((x) => x.status === 'ok').length));

function inGame(app, id, js) {
  return app.evaluate(
    async ({ webContents, session }, [accId, code]) => {
      const ses = session.fromPartition(`persist:acct-${accId}`);
      const wc = webContents
        .getAllWebContents()
        .filter((w) => !w.isDestroyed() && w.session === ses && w.getURL().startsWith('http'))
        .sort((a, b) => b.id - a.id)[0];
      if (!wc) throw new Error('jogo da conta não encontrado');
      return wc.executeJavaScript(code, true);
    },
    [id, js],
  );
}

const noPainel = (seletor) =>
  `(() => { const h = document.querySelector('evo-assistente'); const r = h && h.shadowRoot; return r ? r.querySelector(${JSON.stringify(seletor)}) : null; })()`;
const textoPainel = (app, id) => inGame(app, id, `(() => { const h = document.querySelector('evo-assistente'); return h ? h.shadowRoot.textContent : null; })()`);

/** Clique REAL (evento de entrada do navegador, isTrusted = true) num elemento do painel. */
async function clicar(app, id, seletor) {
  const p = await inGame(app, id, `(() => { const e = ${noPainel(seletor)}; if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }; })()`);
  if (!p) throw new Error(`elemento do painel não achado: ${seletor}`);
  await app.evaluate(
    ({ webContents, session }, [accId, x0, y0]) => {
      let x = x0;
      let y = y0;
      const ses = session.fromPartition(`persist:acct-${accId}`);
      const wc = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.session === ses && w.getURL().startsWith('http')).sort((a, b) => b.id - a.id)[0];
      const z = wc.getZoomFactor(); // o MultiDeck pode aplicar zoom por conta: a entrada é em pixels da view
      x = Math.round(x * z);
      y = Math.round(y * z);
      wc.sendInputEvent({ type: 'mouseMove', x, y });
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    },
    [id, p.x, p.y],
  );
}

test('Evo Assistente: painel só na conta ligada, ranqueia, "Ir e farmar" só com clique real, mercado, sem rede nem token', async () => {
  test.setTimeout(120_000);
  const { app, win } = await launch();
  const dir = variacaoDeTeste();
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, dir);
  const { token, report } = await win.evaluate(() => window.deck.analyzeExtension('folder'));
  expect(report.name).toBe('Evo Assistente');
  expect(report.danger).toEqual([]);
  expect(report.mainWorld).toBe(true);
  expect(report.page).toBe('src/popup.html');
  const { id: extId } = await win.evaluate((t) => window.deck.installExtension(t, false, []), token);

  const a = await win.evaluate((u) => window.deck.addAccount('A', u), `http://127.0.0.1:${port}/jogo/A`);
  const b = await win.evaluate((u) => window.deck.addAccount('B', u), `http://127.0.0.1:${port}/jogo/B`);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(2);

  // registra toda requisição das duas contas (eventos que o MultiDeck não usa: onCompleted/onErrorOccurred)
  await app.evaluate(({ session }, ids) => {
    globalThis.__evoUrls = [];
    for (const id of ids) {
      const wr = session.fromPartition(`persist:acct-${id}`).webRequest;
      wr.onCompleted((d) => globalThis.__evoUrls.push(d.url));
      wr.onErrorOccurred((d) => globalThis.__evoUrls.push(d.url));
    }
  }, [a.id, b.id]);

  const on = await win.evaluate(([e, acc]) => window.deck.setExtensionEnabled(e, acc, true), [extId, a.id]);
  expect(on.reloaded).toEqual([a.id]);

  // painel em A lista os Digimons (party + storage) com Nota; B não tem painel
  await expect.poll(() => textoPainel(app, a.id).catch(() => null), { timeout: 20_000 }).toContain('Viramon');
  const t0 = await textoPainel(app, a.id);
  for (const s of ['Vacimon', 'Datamon', 'Viramon', 'Nota SS', 'conectado ao jogo']) expect(t0).toContain(s);
  expect(await inGame(app, b.id, `document.querySelector('evo-assistente') === null`)).toBe(true);

  // escolhe o Vacimon e marca os atributos que o jogo mostraria (Virulo = Virus, Datulo = Data)
  await clicar(app, a.id, '[data-acao="escolher"][data-chave="party:0"]');
  await expect.poll(() => textoPainel(app, a.id), { timeout: 5_000 }).toContain('Upando: Vacimon Lv 35 (Vaccine)');
  // atributos vêm da wiki do jogo sozinhos (nada a marcar) e o elemento aparece no Digimon
  await expect.poll(() => inGame(app, a.id, `${noPainel('[data-especie="Virulo"].attrs')} === null && ${noPainel('[data-especie="Datulo"].attrs')} === null`), { timeout: 10_000 }).toBe(true);
  await clicar(app, a.id, '[data-acao="aba"][data-aba="digimons"]');
  await expect.poll(() => textoPainel(app, a.id), { timeout: 20_000 }).toContain('Fogo');
  await clicar(app, a.id, '[data-acao="aba"][data-aba="cacadas"]');

  // ranqueamento: vantagem + faixa certa; a área alta fica bloqueada (party abaixo do mínimo)
  const ordem = () => inGame(app, a.id, `Array.from(document.querySelector('evo-assistente').shadowRoot.querySelectorAll('[data-zona][data-posicao]')).map((e) => e.dataset.zona)`);
  await expect.poll(ordem, { timeout: 5_000 }).toEqual(['caca_virulo', 'caca_datulo', 'area_baixa', 'area_alta']);
  const t1 = await textoPainel(app, a.id);
  expect(t1).toContain('Vaccine vs Virus ×1,5 · Lv 30–38');
  expect(t1).toContain('Vaccine vs Data ×0,8');
  expect(await inGame(app, a.id, `${noPainel('[data-acao="ir"][data-zona="area_alta"]')}.disabled`)).toBe(true);
  // caçada que só a wiki conhece (Viramon, Rookie): recomendada, mas sem id de mapa o "Ir" fica desligado
  await expect.poll(() => inGame(app, a.id, `${noPainel('[data-chave="normal|Viramon"][data-posicao] button')}?.disabled ?? null`), { timeout: 10_000 }).toBe(true);

  // nada foi enviado ao jogo até aqui; um clique "de script" (isTrusted = false) também não envia
  const mudancas = () => recebidos.filter((t) => t.includes('"change_zone"'));
  expect(mudancas()).toEqual([]);
  await inGame(app, a.id, `${noPainel('[data-acao="ir"][data-zona="caca_virulo"]')}.click()`);
  await win.waitForTimeout(800);
  expect(mudancas()).toEqual([]);
  await clicar(app, a.id, '[data-acao="aba"][data-aba="registro"]');
  await expect.poll(() => textoPainel(app, a.id)).toContain('clique ignorado: não veio do usuário');
  await clicar(app, a.id, '[data-acao="aba"][data-aba="cacadas"]');

  // clique real: change_zone pelo socket do jogo e Auto-Farm oficial ligado (tecla F)
  expect(await inGame(app, a.id, `localStorage.getItem('digimon_farm_cfg')`)).toBeNull();
  await clicar(app, a.id, '[data-acao="ir"][data-zona="caca_virulo"]');
  await expect.poll(mudancas, { timeout: 10_000 }).toEqual(['42["change_zone",{"zone_id":"caca_virulo"}]']);
  await expect.poll(() => inGame(app, a.id, `JSON.parse(localStorage.getItem('digimon_farm_cfg') || 'null')?.enabled ?? null`), { timeout: 10_000 }).toBe(true);
  await clicar(app, a.id, '[data-acao="aba"][data-aba="registro"]');
  await expect.poll(() => textoPainel(app, a.id), { timeout: 5_000 }).toContain('Auto-Farm do jogo ligado (tecla F)');
  const t2 = await textoPainel(app, a.id);
  expect(t2).toContain('você pediu: ir para Virulo');
  expect(t2).toContain('change_zone enviado (caca_virulo)');
  expect(mudancas().length).toBe(1);

  // mercado: o usuário busca no jogo; o painel anota Nota/Power e destaca a boa oferta (nada é comprado)
  await inGame(app, a.id, 'window.buscarMercado()');
  await clicar(app, a.id, '[data-acao="aba"][data-aba="mercado"]');
  await expect.poll(() => inGame(app, a.id, `document.querySelector('evo-assistente').shadowRoot.querySelectorAll('[data-anuncio]').length`), { timeout: 5_000 }).toBe(3);
  const boas = await inGame(app, a.id, `Array.from(document.querySelector('evo-assistente').shadowRoot.querySelectorAll('[data-anuncio].boa')).map((e) => e.dataset.anuncio)`);
  expect(boas).toEqual(['L1']);
  expect(recebidos.filter((t) => /market_buy|buy_order/.test(t))).toEqual([]);

  // o que saiu das contas: só a página, o script e o socket do jogo falso
  const urls = await app.evaluate(() => globalThis.__evoUrls);
  const externas = urls.filter((u) => !u.startsWith('chrome-extension://') && !u.startsWith('devtools://'));
  expect(externas.length).toBeGreaterThan(0);
  const base = `127.0.0.1:${port}/`;
  for (const u of externas) expect(u).toMatch(new RegExp(`^(https?|wss?)://${base.replaceAll('.', '\\.')}(jogo/[AB]|jogo\\.js|wiki/(digimon(/[a-z0-9-]+)?|sistemas/cacadas)$|socket\\.io/\\?EIO=4&transport=websocket|favicon\\.ico)`));
  for (const p of pedidos) expect(p).toMatch(/^\/(jogo\/[AB]|jogo\.js|wiki\/(digimon(\/[a-z0-9-]+)?|sistemas\/cacadas)$|socket\.io\/\?EIO=4&transport=websocket|favicon\.ico)/);
  // só o jogo fala no socket: login, change_zone (do clique) e market_search (da busca do usuário)
  expect([...new Set(recebidos.map((t) => JSON.parse(t.slice(2))[0]))].sort()).toEqual(['change_zone', 'login', 'market_search']);

  // token: está no localStorage do jogo (controle), mas nunca no painel nem no armazenamento da extensão
  expect(await inGame(app, a.id, `localStorage.getItem('digimon_session_token')`)).toBe(TOKEN);
  expect(await textoPainel(app, a.id)).not.toContain(TOKEN);
  await win.evaluate(([e, acc]) => window.deck.openExtension(e, acc), [extId, a.id]);
  const lerStorage = () =>
    app.evaluate(async ({ BrowserWindow }, eid) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().startsWith(`chrome-extension://${eid}/`));
      if (!w) return null;
      return w.webContents.executeJavaScript('new Promise((r) => chrome.storage.local.get(null, (x) => r(JSON.stringify(x))))', true);
    }, extId);
  await expect.poll(lerStorage, { timeout: 10_000 }).toContain('caca_virulo'); // controle: o armazenamento é este
  const guardado = await lerStorage();
  expect(guardado).not.toContain(TOKEN);
  expect(guardado).not.toContain('tamer_e2e');
  await expect.poll(lerStorage, { timeout: 10_000 }).toContain('Auto-Farm do jogo ligado');
  await app.close();
});
