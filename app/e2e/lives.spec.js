// Contas "Live (Kick)": canal falso local (nunca kick.com) no lugar da base, só em desenvolvimento.
// /morto = canal offline (sem vídeo); /vivo = vídeo tocando (canvas → MediaStream, sem rede).
// Confere: troca para o próximo canal, estado na célula, sem som por padrão e "Pausar tudo" fecha a live.
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let base;

const VIVO = `<!doctype html><title>vivo</title><body style="margin:0;background:#000">
<canvas width="64" height="36"></canvas><video autoplay muted playsinline width="320" height="180"></video>
<script>
const c = document.querySelector('canvas'); const g = c.getContext('2d'); let n = 0;
setInterval(() => { g.fillStyle = n++ % 2 ? '#f00' : '#00f'; g.fillRect(0, 0, 64, 36); }, 100);
const v = document.querySelector('video'); v.srcObject = c.captureStream(10); v.play().catch(() => {});
</script></body>`;
const MORTO = '<!doctype html><title>offline</title><body><p>Canal offline</p></body>';

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p !== '/vivo' && p !== '/morto') {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(p === '/vivo' ? VIVO : MORTO);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => server?.close());

test('live: canal offline passa para o próximo, célula mostra o estado e Pausar tudo fecha', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-e2e-lives-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData, { IDLEX_E2E_KICK_SERVER: base }) });
  try {
    const win = await app.firstWindow();
    await win.waitForFunction(() => typeof window.deck?.getState === 'function');
    // canal inválido é recusado no main
    await expect(win.evaluate(() => window.deck.addLiveAccount('X', ['../evil']))).rejects.toThrow();
    const acc = await win.evaluate(() => window.deck.addLiveAccount('Live', ['morto', 'vivo']));
    expect(acc).toMatchObject({ kind: 'live', channels: ['morto', 'vivo'], url: 'https://kick.com/morto', muted: true });

    const live = () => win.evaluate((id) => window.deck.getState().then((s) => s.status[id]?.live ?? null), acc.id);
    await expect.poll(live, { timeout: 20_000 }).toMatchObject({ channel: 'vivo', state: 'ao-vivo' });
    await expect(win.locator(`.cell[data-id="${acc.id}"] .live-note`)).toHaveText('📺 vivo · ao vivo');
    // a página aberta é a do canal falso local (a URL foi montada no main com a base de teste)
    const url = await app.evaluate(({ webContents, session }, id) => {
      const ses = session.fromPartition(`persist:acct-${id}`);
      return webContents.getAllWebContents().find((w) => w.session === ses)?.getURL();
    }, acc.id);
    expect(url).toBe(`${base}/vivo`);

    await win.evaluate(() => window.deck.pauseAll());
    await expect.poll(live, { timeout: 10_000 }).toBe(null);
    await expect(win.locator(`.cell[data-id="${acc.id}"] .live-note`)).toBeHidden();
  } finally {
    await app.close();
  }
});
