// Gera os ícones do IdleStack (rodar de novo se o desenho em src/main/icon.js mudar):
// - src/assets: tray.png (16), tray@2x.png (32), icon-256.png, icon.ico (16–256), icon.svg — usados pelo app;
// - build/icons: PNG 16–512 e build/icon.ico — usados pelo instalador (electron-builder);
// - ../site: icon.svg, favicon.png (32) e og.png (512, prévia de compartilhamento) — usados pelo site.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logoIco, logoPng, logoSvg } from '../src/main/icon.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const assets = path.join(root, 'src', 'assets');
const icons = path.join(root, 'build', 'icons');
const site = path.join(root, '..', 'site');
fs.mkdirSync(assets, { recursive: true });
fs.mkdirSync(icons, { recursive: true });

const write = (file, data) => {
  fs.writeFileSync(file, data);
  console.log(path.relative(root, file));
};
for (const [name, size] of [['tray.png', 16], ['tray@2x.png', 32], ['icon-256.png', 256]]) write(path.join(assets, name), logoPng(size));
const ico = logoIco();
write(path.join(assets, 'icon.ico'), ico);
write(path.join(assets, 'icon.svg'), logoSvg());
write(path.join(root, 'build', 'icon.ico'), ico);
for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) write(path.join(icons, `${size}x${size}.png`), logoPng(size));
if (fs.existsSync(site)) {
  write(path.join(site, 'icon.svg'), logoSvg());
  write(path.join(site, 'favicon.png'), logoPng(32));
  write(path.join(site, 'og.png'), logoPng(512));
}
