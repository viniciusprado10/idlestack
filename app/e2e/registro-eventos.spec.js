// 1.3.2: registro de eventos por conta. Jogo falso local que abre um WebSocket (com ?token na URL) que o servidor
// derruba: o registro mostra cada reconexão, a recarga e as mudanças gerais; o arquivo fica em userData e nunca
// guarda a consulta da URL; a tela abre pelo ⋯ da conta e "Copiar tudo" leva o texto para a área de transferência.
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let base;
let wsOpened = 0;

const JOGO = `<!doctype html><title>jogo</title><body>jogo<script>
function conectar() {
  const ws = new WebSocket(location.origin.replace('http', 'ws') + '/ws?token=SEGREDO123');
  ws.onclose = () => setTimeout(conectar, 2500);
}
conectar();
</script></body>`;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(JOGO);
  });
  server.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    wsOpened++;
    setTimeout(() => socket.destroy(), 500); // servidor derruba a conexão
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => server?.close());

test('registro de eventos: reconexões do jogo, recarga, Modo jogo; arquivo local sem consulta; tela e cópia', async () => {
  test.setTimeout(90_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-e2e-eventos-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  try {
    const win = await app.firstWindow();
    await win.waitForFunction(() => typeof window.deck?.getState === 'function');
    const acc = await win.evaluate((u) => window.deck.addAccount('Digimon', `${u}/play`), base);
    const events = () => win.evaluate((id) => window.deck.listEvents(id), acc.id);
    const conexoes = async () => (await events()).filter((e) => e.type === 'conexao').reduce((n, e) => n + e.count, 0);

    await expect.poll(conexoes, { timeout: 20_000 }).toBeGreaterThanOrEqual(2); // abriu, caiu, reabriu
    let list = await events();
    expect(list.find((e) => e.type === 'conexao').detail).toBe(`${base.replace('http', 'ws')}/ws`);
    expect(list.some((e) => e.type === 'ligada')).toBe(true);
    expect(list.find((e) => e.type === 'carregou').detail).toBe(`${base}/play`);
    expect(list.some((e) => e.type === 'app' && e.id === null)).toBe(true);

    await win.evaluate((id) => window.deck.reloadAccount(id), acc.id);
    await win.evaluate(() => window.deck.setGameMode(true));
    await expect.poll(async () => (await events()).map((e) => e.type)).toEqual(expect.arrayContaining(['recarregar', 'modo-jogo']));
    list = await events();
    expect(list.find((e) => e.type === 'recarregar').label).toBe('Recarregada por você');

    // arquivo local: uma linha JSON por evento, nunca a ?consulta (onde vão tokens)
    const file = fs.readFileSync(path.join(userData, 'eventos.log'), 'utf8');
    expect(file).toContain('"type":"conexao"');
    expect(file).not.toContain('SEGREDO123');
    expect(file).not.toContain('token=');

    // tela pelo ⋯ da conta
    await win.click(`[data-key="${acc.id}:more"]`);
    await win.click(`[data-key="${acc.id}:events"]`);
    await expect(win.locator('#dlg-events')).toBeVisible();
    await expect(win.locator('#events-title')).toContainText('Digimon');
    await expect(win.locator('#events-box .ev-conexao').first()).toBeVisible();
    await expect(win.locator('#events-box .ev-global').first()).toBeVisible();
    await win.check('#events-only-account');
    await expect(win.locator('#events-box .ev-global')).toHaveCount(0);
    await app.evaluate(({ clipboard }) => clipboard.writeText(''));
    await win.click('#btn-events-copy');
    await expect(win.locator('#events-status')).toContainText('Copiado');
    const text = await app.evaluate(({ clipboard }) => clipboard.readText());
    expect(text.split('\n')[0]).toMatch(/^Registro de eventos — Digimon \(IdleStack /);
    expect(text).toContain('Jogo abriu conexão com o servidor');
    expect(text).not.toContain('SEGREDO123');
    await win.click('#dlg-events button[type=submit]');
    await expect(win.locator('#dlg-events')).toBeHidden();
  } finally {
    await app.close();
  }
});

// 1.3.3: no Modo jogo, a conexão que cai em ciclo tira a conta do congelamento (e fica registrado na conta)
test('Modo jogo: conta cuja conexão cai sem parar sai do congelamento e o registro explica', async () => {
  test.setTimeout(180_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-e2e-reconexao-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  try {
    const win = await app.firstWindow();
    await win.waitForFunction(() => typeof window.deck?.getState === 'function');
    const acc = await win.evaluate((u) => window.deck.addAccount('Digimon', `${u}/play`), base);
    const snap = () => app.evaluate(() => globalThis.__idlexGameMode.snapshot());
    await expect.poll(async () => (await win.evaluate((id) => window.deck.listEvents(id), acc.id)).some((e) => e.type === 'carregou')).toBe(true);

    await win.evaluate(() => window.deck.setGameMode(true));
    await expect.poll(async () => (await snap()).entries.find((e) => e.id === acc.id)?.role).toBe('game');
    expect((await snap()).cycling).toBe(1);

    // o jogo reconecta ~2,5 s depois de cada queda (mais devagar com a página congelada): na 4ª conexão em ciclo a conta é liberada
    await expect.poll(async () => (await snap()).exempt, { timeout: 120_000 }).toEqual([acc.id]);
    const s = await snap();
    expect(s.on).toBe(true);
    expect(s.cycling).toBe(0);
    await expect.poll(async () => (await snap()).entries.find((e) => e.id === acc.id)).toMatchObject({ state: 'active', attached: false });
    const ev = (await win.evaluate((id) => window.deck.listEvents(id), acc.id)).find((e) => e.type === 'modo-jogo' && e.id === acc.id);
    expect(ev.detail).toMatch(/^parou de congelar esta conta: a conexão do jogo caiu 4 vezes em \d+ s/);

    // continua liberada durante o resto do modo
    await new Promise((r) => setTimeout(r, 4000));
    expect((await snap()).entries.find((e) => e.id === acc.id).state).toBe('active');
  } finally {
    await app.close();
  }
});
