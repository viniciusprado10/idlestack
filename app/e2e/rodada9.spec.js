// Rodada 9: "Atualizar agora" e avisos no celular (ntfy) contra um servidor local falso (só em desenvolvimento:
// IDLEX_E2E_UPDATE_SERVER / IDLEX_E2E_NTFY_SERVER). Nenhum instalador roda: em DEV o executor só registra.
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXE = Buffer.from('MZ instalador falso do e2e');
const SHA = crypto.createHash('sha256').update(EXE).digest('hex');
let server;
let base;
let badHash = true;
const posts = [];

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const json = (o) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)));
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        posts.push({ url: req.url, title: req.headers.title, tags: req.headers.tags, cookie: req.headers.cookie ?? null, body });
        json({ id: 'x' });
      });
      return;
    }
    if (req.url === '/api/releases/latest') return json({ tag_name: 'v9.9.9' });
    if (req.url === '/api/releases/tags/v9.9.9') return json({ tag_name: 'v9.9.9', assets: [{ name: 'IdleStack-Setup.exe', size: EXE.length, digest: `sha256:${SHA}` }] });
    if (req.url === '/download/v9.9.9/IdleStack-Setup.exe.sha256') {
      res.writeHead(200);
      return res.end(`${badHash ? 'f'.repeat(64) : SHA}  dist/IdleStack-Setup.exe\n`);
    }
    if (req.url === '/download/v9.9.9/IdleStack-Setup.exe') {
      res.writeHead(302, { location: '/assets/1' }); // redirecionamento no mesmo host permitido
      return res.end();
    }
    if (req.url === '/assets/1') {
      res.writeHead(200, { 'content-length': EXE.length });
      return res.end(EXE);
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => server?.close());

test('rodada 9: aviso de versão, hash errado recusado, download conferido; ntfy Enviar teste', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlex-e2e-r9-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData, { IDLEX_E2E_UPDATE_SERVER: base, IDLEX_E2E_NTFY_SERVER: base }) });
  try {
    const win = await app.firstWindow();
    await win.waitForFunction(() => typeof window.deck?.getState === 'function');
    await app.evaluate(() => globalThis.__idlexUpdate.check());
    await expect(win.locator('#update-text')).toHaveText('IdleStack 9.9.9 disponível', { timeout: 10_000 });
    await expect(win.locator('#btn-update-later')).toBeVisible();
    const dir = await app.evaluate(() => globalThis.__idlexUpdate.dir());

    // .sha256 diferente do digest da API → recusa, nada fica no disco, nada é executado
    await win.locator('#btn-update-now').click();
    await expect(win.locator('#update-text')).toHaveText(/Atualização falhou: .*não batem/, { timeout: 10_000 });
    expect(fs.existsSync(dir)).toBe(false);

    // agora tudo bate: baixa, confere, a caixa nativa (gancho de teste) diz sim e o executor falso registra
    badHash = false;
    await app.evaluate(() => globalThis.__idlexUpdate.answer(true));
    await win.locator('#btn-update-now').click();
    await expect.poll(() => app.evaluate(() => globalThis.__idlexUpdate.launched().length), { timeout: 10_000 }).toBe(1);
    const [{ file }] = await app.evaluate(() => globalThis.__idlexUpdate.launched());
    expect(path.basename(file)).toBe('IdleStack-Setup.exe');
    expect(fs.readFileSync(file)).toEqual(EXE);
    await expect(win.locator('#update-text')).toHaveText('Instalando IdleStack 9.9.9…');

    // ntfy: gerar tópico e Enviar teste chega no servidor (sem cookie)
    await win.locator('#btn-settings').click();
    await win.locator('#phone-new-topic').click();
    await expect(win.locator('#phone-topic')).toHaveValue(/^idlex-[A-Za-z0-9]{20}$/);
    const topic = await win.locator('#phone-topic').inputValue();
    await win.locator('#phone-test').click();
    await expect(win.locator('#phone-status')).toHaveText(/Teste enviado/, { timeout: 10_000 });
    expect(posts).toEqual([{ url: `/${topic}`, title: 'IdleStack: teste', tags: 'tada', cookie: null, body: expect.stringContaining('Funcionou') }]);
    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    await app.close();
  }
});
