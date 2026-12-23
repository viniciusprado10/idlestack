// Contas "Live (Kick)": observa a página do canal e troca de canal quando ele está offline.
// Sem rede própria (quem fala com a Kick é a página da conta), sem ler cookies, tokens nem textos da página:
// a sonda roda num mundo isolado (não enxerga as variáveis da página nem é vista por ela) e devolve só
// três valores do <video> principal: existe, está tocando, tempo atual.
import { LiveRotation, channelFromUrl, channelUrl, LIVE_TIMINGS } from '../shared/live.js';

/** Mundo isolado só da sonda (o 0 é o da página; extensões usam outros). */
export const LIVE_WORLD_ID = 1077;

/**
 * Fonte FIXA da sonda (nunca montada com dados): o maior <video> da página e o estado dele; desde a 1.2.0 também o
 * saldo de pontos de canal (só o texto curto de UM elemento conhecido, e só se parecer um número) e se há
 * alguém logado na plataforma (existe o menu do usuário / o botão de entrar). 1.3.7: `air` = a página mostra o canal
 * no ar (existe o contador de espectadores) ou offline (existe o selo de offline); 1.3.8: `ad` = há anúncio na tela. Só se o elemento existe. Nada de cookie, armazenamento,
 * token ou outros textos da página; o main saneia tudo (cleanProbe). Seletores das páginas da Twitch e da Kick:
 * se o site mudar, pontos/login/no ar ficam "não sei" (null) e a live continua funcionando.
 */
export const LIVE_PROBE = `(() => {
  let best = null;
  let area = 0;
  let playing = null;
  let playingArea = 0;
  for (const v of document.querySelectorAll('video')) {
    const a = v.clientWidth * v.clientHeight;
    if (a >= area) { area = a; best = v; }
    if (!v.paused && !v.ended && v.readyState >= 2 && a >= playingArea) { playingArea = a; playing = v; }
  }
  if (playing) best = playing;
  const first = (list) => { for (const s of list) { const e = document.querySelector(s); if (e) return e; } return null; };
  const pts = first(['[data-test-selector="copo-balance-string"]', '[data-testid="channel-points-balance"]']);
  const raw = pts ? String(pts.textContent).trim().slice(0, 16) : '';
  const points = /^[0-9][0-9.,\\s]*(k|K|m|M|mil|mi)?$/.test(raw) ? raw : null;
  const login = first(['[data-a-target="user-menu-toggle"]', '[data-testid="user-menu"]']) ? true
    : first(['[data-a-target="login-button"]', '[data-testid="login-button"]']) ? false : null;
  const air = first(['[data-a-target="animated-channel-viewers-count"]']) ? true : first(['.channel-status-info--offline']) ? false : null;
  const ad = Boolean(first(['[data-a-target="video-ad-label"]', '[data-a-target="video-ad-countdown"]']));
  if (!best) return { video: false, playing: false, t: 0, points, login, air, ad };
  return { video: true, playing: !best.paused && !best.ended && best.readyState >= 2, t: best.currentTime, points, login, air, ad };
})()`;

/** Roda a sonda fixa no mundo isolado; null se a página estiver carregando/caída. */
export async function probeLive(wc) {
  let sample = null;
  if (wc.isDestroyed()) return null;
  try {
    sample = await wc.executeJavaScriptInIsolatedWorld(LIVE_WORLD_ID, [{ code: LIVE_PROBE }]);
  } catch {
    sample = null;
  }
  return sample;
}

/**
 * Liga a observação numa conta live. `rt` = runtime do AccountManager; `later(ms, fn)` = timer preso à view
 * (some quando a conta desliga, pausa ou é recriada); `changed()` avisa a UI.
 * Devolve { url (primeiro endereço), snapshot(), homeUrl() }.
 */
export function watchLive({ acc, wc, later, changed, base, timings = LIVE_TIMINGS, lastInputAt = () => 0, now = Date.now }) {
  const rot = new LiveRotation(acc.channels, timings);
  const t = rot.t;
  let last = JSON.stringify(rot.snapshot());
  const notify = () => {
    const next = JSON.stringify(rot.snapshot());
    if (next !== last) {
      last = next;
      changed();
    }
  };
  const homeUrl = () => channelUrl(rot.channel ?? acc.channels[0], base);
  const apply = (action) => {
    if (!action || wc.isDestroyed()) return;
    if (action.idle) wc.loadURL('about:blank').catch(() => {}); // todos offline: descarrega e reconfere depois
    else wc.loadURL(homeUrl()).catch(() => {});
  };
  const tick = async () => {
    if (wc.isDestroyed()) return;
    let sample = null;
    if (rot.state !== 'offline') {
      // raid/clique levou a página para outro lugar e ninguém mexe nela há um tempo: volta ao canal certo
      const here = channelFromUrl(wc.getURL(), base);
      if (here?.toLowerCase() !== rot.channel?.toLowerCase() && now() - lastInputAt() >= t.returnAfterInputMs) {
        apply(rot.switchTo(rot.index));
        notify();
        later(t.sampleMs, tick);
        return;
      }
      sample = await probeLive(wc); // página carregando/caída (null): conta como "não andou"
    }
    if (wc.isDestroyed()) return;
    apply(rot.observe(sample, now()));
    notify();
    later(t.sampleMs, tick);
  };
  later(t.sampleMs, tick);
  return { url: homeUrl(), homeUrl, snapshot: () => rot.snapshot() };
}
