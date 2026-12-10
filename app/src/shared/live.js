// Contas do tipo "Live (Kick)": validação dos canais e a regra de rotação quando o canal fica offline.
// Puro (sem Electron): usado pelo main (que monta as URLs e decide) e pela UI (validação do diálogo e rótulos).

export const ACCOUNT_KINDS = Object.freeze(['game', 'live']);
export const KICK_BASE = 'https://kick.com';
export const CHANNEL_RE = /^[A-Za-z0-9_-]{1,25}$/;
export const MAX_CHANNELS = 20;

/** Tempos padrão: amostra a cada 15 s; 4 amostras sem o vídeo andar = offline; tudo offline → reconfere em 5 min. */
export const LIVE_TIMINGS = Object.freeze({
  sampleMs: 15_000,
  offlineSamples: 4,
  recheckMs: 5 * 60_000,
  priorityMs: 15 * 60_000, // assistindo um canal de reserva há tanto tempo: tenta de novo o primeiro da lista
  returnAfterInputMs: 2 * 60_000, // página saiu do canal (raid) e ninguém mexeu nela: volta ao canal certo
});

export const LIVE_STATE_LABEL = Object.freeze({ 'ao-vivo': 'ao vivo', offline: 'offline', trocando: 'trocando…' });

export function isChannelName(v) {
  return typeof v === 'string' && CHANNEL_RE.test(v);
}

/** Lista limpa: só nomes válidos, sem repetidos (sem diferenciar maiúsculas), no máximo MAX_CHANNELS. */
export function sanitizeChannels(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    if (!isChannelName(item) || seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    out.push(item);
    if (out.length >= MAX_CHANNELS) break;
  }
  return out;
}

/**
 * Texto do diálogo (um canal por linha, vírgula ou espaço) → { channels, invalid }. Aceita colar o endereço
 * do canal (`kick.com/nome`): fica só o nome.
 */
export function parseChannels(text) {
  const channels = [];
  const invalid = [];
  const seen = new Set();
  for (let part of String(text ?? '').split(/[\s,;]+/)) {
    if (!part) continue;
    const m = /^(?:https?:\/\/)?(?:www\.)?kick\.com\/([^/?#]+)\/?$/i.exec(part);
    if (m) part = m[1];
    if (!isChannelName(part)) {
      invalid.push(part.slice(0, 40));
      continue;
    }
    if (seen.has(part.toLowerCase())) continue;
    seen.add(part.toLowerCase());
    channels.push(part);
  }
  if (channels.length > MAX_CHANNELS) invalid.push(`mais de ${MAX_CHANNELS} canais`);
  return { channels: channels.slice(0, MAX_CHANNELS), invalid };
}

/** URL do canal (o main é quem monta; `base` só muda nos e2e de desenvolvimento). */
export function channelUrl(channel, base = KICK_BASE) {
  if (!isChannelName(channel)) throw new Error('canal inválido');
  return `${base}/${channel}`;
}

/** Canal da URL atual (primeiro trecho do caminho) se a origem for a da base; senão null. */
export function channelFromUrl(url, base = KICK_BASE) {
  let u;
  let b;
  try {
    u = new URL(url);
    b = new URL(base);
  } catch {
    return null;
  }
  if (u.origin !== b.origin) return null;
  const first = u.pathname.split('/')[1] ?? '';
  return isChannelName(first) ? first : null;
}

/** Amostra vinda da página (dado não confiável): só booleanos e um número finito passam. */
export function cleanSample(raw) {
  const t = Number(raw?.t);
  return { video: raw?.video === true, playing: raw?.playing === true, t: Number.isFinite(t) && t >= 0 ? t : 0 };
}

/**
 * Rotação dos canais de uma conta. `observe(amostra, agora)` devolve o que fazer:
 * `{ load: índice }` (abrir esse canal), `{ idle: true }` (todos offline: descarrega e espera) ou null.
 * "Ao vivo" = existe vídeo tocando e o tempo dele andou desde a amostra anterior (não basta o elemento existir).
 */
export class LiveRotation {
  constructor(channels, timings = LIVE_TIMINGS) {
    this.channels = sanitizeChannels(channels);
    this.t = { ...LIVE_TIMINGS, ...timings };
    this.index = 0;
    this.state = 'trocando';
    this.stalls = 0;
    this.lastT = null;
    this.tried = new Set();
    this.liveSince = null;
    this.waitUntil = 0;
  }

  get channel() {
    return this.channels[this.index] ?? null;
  }

  /** Começa (ou recomeça) num canal: zera a contagem. */
  switchTo(index) {
    this.index = index;
    this.state = 'trocando';
    this.stalls = 0;
    this.lastT = null;
    this.liveSince = null;
    return { load: index };
  }

  observe(sample, now = Date.now()) {
    if (!this.channels.length) return null;
    if (this.state === 'offline') {
      if (now < this.waitUntil) return null;
      this.tried.clear();
      return this.switchTo(0);
    }
    const s = cleanSample(sample);
    const advancing = s.playing && this.lastT !== null && s.t > this.lastT + 0.1;
    this.lastT = s.playing ? s.t : null;
    if (advancing) {
      this.stalls = 0;
      this.tried.clear();
      if (this.state !== 'ao-vivo') {
        this.state = 'ao-vivo';
        this.liveSince = now;
      }
      if (this.index > 0 && now - this.liveSince >= this.t.priorityMs) return this.switchTo(0);
      return null;
    }
    if (++this.stalls < this.t.offlineSamples) {
      if (this.state === 'ao-vivo' && this.stalls >= 2) this.state = 'trocando'; // travou: ainda conferindo
      return null;
    }
    this.tried.add(this.index);
    const next = this.channels.findIndex((_c, i) => !this.tried.has(i));
    if (next >= 0) return this.switchTo(next);
    this.state = 'offline';
    this.stalls = 0;
    this.lastT = null;
    this.waitUntil = now + this.t.recheckMs;
    return { idle: true };
  }

  snapshot() {
    return { channel: this.channel, state: this.state, index: this.index, total: this.channels.length };
  }
}

/** Texto da célula: "📺 canal · ao vivo". */
export function liveCellLabel(live) {
  if (!live || !live.channel) return '';
  return `📺 ${live.channel} · ${LIVE_STATE_LABEL[live.state] ?? live.state}`;
}
