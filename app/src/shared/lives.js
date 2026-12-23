// Lives da Twitch e da Kick dentro de uma conta de jogo (janela "Lives", versão 1.2.0).
// Puro (sem Electron): validação dos canais por plataforma, saneamento do config, o plano de quais lives ficam
// abertas (limite, "Ordem e reserva", encerradas reconferidas) e os textos de estado. O main monta as URLs e
// decide; a janela de Lives usa as mesmas funções para validar o que o usuário digita.
import { CHANNEL_RE, cleanSample, sanitizeChannels } from './live.js';

export const PLATFORMS = Object.freeze(['twitch', 'kick']);
export const PLATFORM_LABEL = Object.freeze({ twitch: 'Twitch', kick: 'Kick' });
/** Endereços fixos (só os e2e de desenvolvimento trocam, com servidor local). */
export const PLATFORM_BASE = Object.freeze({ twitch: 'https://www.twitch.tv', kick: 'https://kick.com' });
/** Nome de canal por plataforma: Twitch 3–25 [A-Za-z0-9_]; Kick 1–25 [A-Za-z0-9_-]. */
export const LIVE_NAME_RE = Object.freeze({ twitch: /^[A-Za-z0-9_]{3,25}$/, kick: CHANNEL_RE });
/** Caminhos do site que não são canal (abrir um deles como "live" confundiria a volta depois de raid). */
const RESERVED = Object.freeze({
  twitch: new Set(['login', 'signup', 'logout', 'directory', 'settings', 'search', 'videos', 'downloads', 'jobs', 'subscriptions', 'inventory', 'wallet', 'drops', 'friends', 'following', 'turbo', 'prime', 'store', 'moderator', 'popout', 'user', 'messages', 'payments', 'privacy', 'legal']),
  kick: new Set(['login', 'signup', 'logout', 'categories', 'browse', 'following', 'search', 'settings', 'dashboard', 'terms-of-service', 'community-guidelines', 'privacy-policy', 'dmca-policy', 'subscriptions', 'video', 'clips']),
});

export const MAX_LIVES_PER_ACCOUNT = 30;
export const MAX_OPEN_MIN = 1;
export const MAX_OPEN_MAX = 20;
export const RECHECK_MIN = 1;
export const RECHECK_MAX = 60;
export const LIVE_MEM_MIN = 256;
export const LIVE_MEM_MAX = 4096;
/** Configuração global das lives (config.lives). */
export const LIVES_DEFAULTS = Object.freeze({ maxOpen: 3, recheckMin: 5, memLimitMB: 1536 });

/** Tempos do acompanhamento (o intervalo de reconferir vem de config.lives.recheckMin). */
export const LIVES_TIMINGS = Object.freeze({
  sampleMs: 15_000, // sonda a cada 15 s
  offlineSamples: 4, // 4 amostras sem o vídeo andar = encerrada
  recheckMs: 5 * 60_000,
  priorityMs: 15 * 60_000, // encerrada de cima só tira a vaga de uma de baixo depois disto (evita vai e volta)
  returnAfterInputMs: 2 * 60_000, // página saiu do canal (raid) e ninguém mexeu nela: volta ao canal certo
  memReloadMs: 10 * 60_000, // acima do limite de RAM: recarrega no máximo 1× a cada 10 min
});

export function isPlatform(p) {
  return typeof p === 'string' && PLATFORMS.includes(p);
}

export function isLiveChannel(platform, name) {
  return isPlatform(platform) && typeof name === 'string' && LIVE_NAME_RE[platform].test(name) && !RESERVED[platform].has(name.toLowerCase());
}

/** Identificador da live dentro da conta: "plataforma:canal" (canal em minúsculas). */
export function liveKey(platform, channel) {
  return `${platform}:${String(channel).toLowerCase()}`;
}

/** Identificador global: "conta|plataforma:canal". */
export function fullLiveKey(accountId, platform, channel) {
  return `${accountId}|${liveKey(platform, channel)}`;
}

/**
 * Texto digitado no rodapé → { platform, channel } ou { error }. Aceita "nome", "@nome", "twitch.tv/nome" e
 * "kick.com/nome" (com ou sem https:// e www.); o endereço decide a plataforma, senão vale a aba aberta.
 */
export function parseLiveInput(text, platform) {
  const s = String(text ?? '').trim();
  if (!s) return { error: 'Digite o nome do canal.' };
  if (s.length > 120) return { error: 'Texto longo demais.' };
  let p = platform;
  let name = s.replace(/^@/, '');
  const m = /^(?:https?:\/\/)?(?:www\.|m\.)?(twitch\.tv|kick\.com)\/([^/?#\s]+)\/?(?:[?#]\S*)?$/i.exec(s);
  if (m) {
    p = m[1].toLowerCase() === 'twitch.tv' ? 'twitch' : 'kick';
    name = m[2];
  } else if (/[/:.]/.test(name)) {
    return { error: 'Use o nome do canal, twitch.tv/nome ou kick.com/nome.' };
  }
  if (!isPlatform(p)) return { error: 'Plataforma inválida.' };
  if (!isLiveChannel(p, name)) {
    return { error: p === 'twitch' ? 'Canal da Twitch inválido (3 a 25 letras, números ou _).' : 'Canal da Kick inválido (até 25 letras, números, _ ou -).' };
  }
  return { platform: p, channel: name };
}

/** URL do canal (o main é quem monta; `bases` só muda nos e2e de desenvolvimento). */
export function liveUrl(platform, channel, bases = PLATFORM_BASE) {
  if (!isLiveChannel(platform, channel)) throw new Error('canal inválido');
  return `${bases[platform]}/${channel}`;
}

/** Página de login da própria plataforma (fixa). A Kick entra pelo botão "Entrar" da página inicial. */
export function loginUrl(platform, bases = PLATFORM_BASE) {
  if (!isPlatform(platform)) throw new Error('plataforma inválida');
  return platform === 'twitch' ? `${bases.twitch}/login` : `${bases.kick}/`;
}

/** Hosts reais de cada plataforma que levam a um canal (a página do canal ou o player embutido). */
const LIVE_HOSTS = Object.freeze({
  twitch: new Set(['twitch.tv', 'www.twitch.tv', 'm.twitch.tv']),
  kick: new Set(['kick.com', 'www.kick.com']),
});
const PLAYER_HOSTS = Object.freeze({ twitch: 'player.twitch.tv', kick: 'player.kick.com' });

/**
 * 1.3.1: link aberto por um jogo → { platform, channel } se for o canal de uma live da Twitch ou da Kick
 * (twitch.tv/nome, m.twitch.tv/nome, player.twitch.tv/?channel=nome, kick.com/nome, player.kick.com/nome);
 * senão null. Só https (ou a base dos e2e). `bases` diferente das reais: só os endereços dela valem.
 */
export function liveFromUrl(url, bases = PLATFORM_BASE) {
  let u;
  try {
    u = new URL(String(url ?? ''));
  } catch {
    return null;
  }
  for (const p of PLATFORMS) {
    if (bases[p] !== PLATFORM_BASE[p]) {
      const channel = channelFromLiveUrl(p, u.href, bases);
      if (channel) return { platform: p, channel };
      continue;
    }
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) continue;
    const host = u.hostname.toLowerCase();
    let name = null;
    if (LIVE_HOSTS[p].has(host)) name = u.pathname.split('/')[1] ?? '';
    else if (host === PLAYER_HOSTS[p]) name = p === 'twitch' ? u.searchParams.get('channel') : u.pathname.split('/')[1];
    if (name && isLiveChannel(p, name)) return { platform: p, channel: name };
  }
  return null;
}

/** O endereço é de um site de live (a conta está navegando na própria Twitch/Kick: seus links não são desviados). */
export function isLiveSite(url) {
  try {
    const host = new URL(String(url ?? '')).hostname.toLowerCase();
    return /(^|\.)(twitch\.tv|kick\.com)$/.test(host);
  } catch {
    return false;
  }
}

/**
 * 1.3.1: o canal clicado no jogo entra na lista da conta (ligado e sem som) ou é religado se já estava lá.
 * → { items, status }: 'added' | 'enabled' | 'already' | 'full' (lista no limite; nada muda).
 */
export function addLiveFromLink(items, platform, channel) {
  const key = liveKey(platform, channel);
  const found = items.find((x) => liveKey(x.platform, x.channel) === key);
  if (found) {
    if (found.enabled) return { items, status: 'already' };
    return { items: items.map((x) => (x === found ? { ...x, enabled: true } : x)), status: 'enabled' };
  }
  if (items.length >= MAX_LIVES_PER_ACCOUNT) return { items, status: 'full' };
  return { items: [...items, { platform, channel, enabled: true, muted: true }], status: 'added' };
}

/** Aviso mostrado na janela Lives depois do clique no jogo. */
export function liveLinkNote(status, platform, channel) {
  const where = `${channel} (${PLATFORM_LABEL[platform]})`;
  if (status === 'added') return `${where} veio do jogo e entrou nas lives desta conta.`;
  if (status === 'enabled') return `${where} veio do jogo e foi religada.`;
  if (status === 'full') return `Limite de ${MAX_LIVES_PER_ACCOUNT} lives por conta: remova uma para trazer ${where}.`;
  return `${where} já está nas lives desta conta.`;
}

/** Canal da URL atual (trecho logo depois da base) se a origem for a da base; senão null. */
export function channelFromLiveUrl(platform, url, bases = PLATFORM_BASE) {
  let u;
  let b;
  try {
    u = new URL(url);
    b = new URL(bases[platform]);
  } catch {
    return null;
  }
  if (u.origin !== b.origin) return null;
  const prefix = b.pathname.replace(/\/$/, '');
  if (prefix && !u.pathname.startsWith(`${prefix}/`)) return null;
  const first = u.pathname.slice(prefix.length).split('/')[1] ?? '';
  return isLiveChannel(platform, first) ? first : null;
}

function int(v, min, max, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
}

/** Item salvo: { platform, channel, enabled, muted } (sem som por padrão). */
export function sanitizeLiveItem(raw) {
  if (!raw || typeof raw !== 'object' || !isLiveChannel(raw.platform, raw.channel)) return null;
  return { platform: raw.platform, channel: raw.channel, enabled: raw.enabled !== false, muted: raw.muted !== false };
}

/** acc.lives: { ordered, max (null = só o limite global), items }. */
export function sanitizeAccountLives(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const items = [];
  const seen = new Set();
  for (const it of Array.isArray(r.items) ? r.items : []) {
    const item = sanitizeLiveItem(it);
    if (!item || seen.has(liveKey(item.platform, item.channel))) continue;
    seen.add(liveKey(item.platform, item.channel));
    items.push(item);
    if (items.length >= MAX_LIVES_PER_ACCOUNT) break;
  }
  const max = r.max === null || r.max === undefined ? null : int(r.max, MAX_OPEN_MIN, MAX_OPEN_MAX, null);
  return { ordered: r.ordered !== false, max, items };
}

/** config.lives (global). */
export function sanitizeLivesSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const mem = r.memLimitMB === null ? null : int(r.memLimitMB, LIVE_MEM_MIN, LIVE_MEM_MAX, LIVES_DEFAULTS.memLimitMB);
  return {
    maxOpen: int(r.maxOpen, MAX_OPEN_MIN, MAX_OPEN_MAX, LIVES_DEFAULTS.maxOpen),
    recheckMin: int(r.recheckMin, RECHECK_MIN, RECHECK_MAX, LIVES_DEFAULTS.recheckMin),
    memLimitMB: mem,
  };
}

/** Lives de uma plataforma, na ordem da lista. */
export function itemsOf(lives, platform) {
  return (lives?.items ?? []).filter((it) => it.platform === platform);
}

/** Junta itens novos aos existentes (sem repetir canal, até o máximo); os copiados mantêm ligada/som. */
export function mergeLiveItems(items, extra) {
  const out = (items ?? []).map((it) => ({ ...it }));
  const seen = new Set(out.map((it) => liveKey(it.platform, it.channel)));
  let added = 0;
  for (const raw of extra ?? []) {
    const it = sanitizeLiveItem(raw);
    if (!it || seen.has(liveKey(it.platform, it.channel)) || out.length >= MAX_LIVES_PER_ACCOUNT) continue;
    seen.add(liveKey(it.platform, it.channel));
    out.push(it);
    added++;
  }
  return { items: out, added };
}

/** Migração: canais de uma conta "Live (Kick)" antiga viram lives da Kick (ligadas, sem som). */
export function legacyLiveItems(acc) {
  if (acc?.kind !== 'live') return [];
  return sanitizeChannels(acc.channels).map((channel) => ({ platform: 'kick', channel, enabled: true, muted: true }));
}

/** Move a live `key` para a posição `index` dentro da lista da MESMA plataforma (as da outra não mudam). */
export function moveLiveItem(items, platform, channel, index) {
  const list = items ?? [];
  const k = liveKey(platform, channel);
  const same = list.filter((it) => it.platform === platform);
  const from = same.findIndex((it) => liveKey(it.platform, it.channel) === k);
  if (from < 0 || !Number.isInteger(index) || index < 0 || index >= same.length) return null;
  const [moved] = same.splice(from, 1);
  same.splice(index, 0, moved);
  let i = 0;
  return list.map((it) => (it.platform === platform ? same[i++] : it));
}

/** Liga/desliga todas as lives de UMA plataforma (as da outra ficam como estão). */
export function setPlatformEnabled(items, platform, enabled) {
  return (items ?? []).map((it) => (it.platform === platform ? { ...it, enabled } : it));
}

/** Ordem de prioridade dentro da conta: a lista da Twitch e depois a da Kick, cada uma na sua ordem. */
function ranked(items) {
  return PLATFORMS.flatMap((p) => items.filter((it) => it.platform === p));
}

/**
 * Quais lives ficam abertas agora.
 * - accounts: contas de jogo [{ id, lives }] na ordem do app; maxOpen: limite global de lives abertas;
 * - open: Set das chaves globais abertas; memo: Map chave → { ended, retryAt, preemptAt };
 * - Por conta, o limite é min(acc.lives.max, o que sobrou do global).
 * - "Ordem e reserva" ligada: ficam as N primeiras elegíveis (uma de cima toma a vaga de uma de baixo; a encerrada
 *   de cima, só depois de preemptAt). Desligada: as abertas ficam; vaga livre vai para a próxima da lista.
 * - Encerrada fica fora até retryAt (reconferir a cada N min).
 * Devolve { open: Map chave → { accountId, item }, states: Map chave → estado das que não estão abertas }.
 */
export function planLives({ accounts, open = new Set(), memo = new Map(), now = Date.now(), maxOpen = LIVES_DEFAULTS.maxOpen, paused = false }) {
  const desired = new Map();
  const states = new Map();
  let remaining = paused ? 0 : maxOpen;
  for (const acc of accounts ?? []) {
    const lives = acc.lives ?? { ordered: true, max: null, items: [] };
    const cap = Math.max(0, Math.min(lives.max ?? Infinity, remaining));
    const key = (it) => fullLiveKey(acc.id, it.platform, it.channel);
    const all = ranked(lives.items ?? []);
    const coolingDown = (it) => {
      const m = memo.get(key(it));
      return Boolean(m?.ended && now < m.retryAt);
    };
    const cands = all.filter((it) => it.enabled && !coolingDown(it));
    let chosen = [];
    if (lives.ordered) {
      for (let i = 0; i < cands.length && chosen.length < cap; i++) {
        const it = cands[i];
        const m = memo.get(key(it));
        if (!open.has(key(it)) && m?.ended && now < m.preemptAt) {
          // reconferir a encerrada de cima ainda não pode tirar a vaga de uma aberta de baixo
          const openBelow = cands.slice(i + 1).filter((x) => open.has(key(x))).length;
          if (cap - chosen.length - openBelow <= 0) continue;
        }
        chosen.push(it);
      }
    } else {
      chosen = cands.filter((it) => open.has(key(it))).slice(0, cap);
      for (const it of cands) {
        if (chosen.length >= cap) break;
        if (!chosen.includes(it)) chosen.push(it);
      }
      chosen = cands.filter((it) => chosen.includes(it)); // mantém a ordem da lista
    }
    for (const it of chosen) desired.set(key(it), { accountId: acc.id, item: it });
    for (const it of all) {
      const k = key(it);
      if (desired.has(k)) continue;
      if (paused && it.enabled) states.set(k, 'pausada');
      else if (!it.enabled) states.set(k, 'desligada');
      else if (coolingDown(it)) states.set(k, 'encerrada');
      else states.set(k, lives.ordered ? 'reserva' : 'sem-vaga');
    }
    remaining -= chosen.length;
  }
  return { open: desired, states };
}

/**
 * Acompanhamento de uma live aberta pela sonda: "ao vivo" = vídeo tocando e o tempo dele andou desde a amostra
 * anterior. 1.3.4: N amostras sem andar → primeiro RECARREGA a página uma vez (`reload` fica true: player da Twitch
 * travado volta assim); só se continuar parada mais N amostras é encerrada. Live travada não é dada como encerrada.
 * 1.3.7: com a página dizendo se o canal está no ar (`air`): no ar e parada → nunca encerrada, recarrega de novo com
 * espera crescente (N, N, 2N, 4N amostras); offline → não é "ao vivo" mesmo com vídeo andando (a Twitch reprisa um
 * vídeo antigo na página do canal offline) e encerra sem recarregar. Sem essa informação (null), vale a regra acima.
 */
export class LiveWatch {
  constructor(timings = LIVES_TIMINGS) {
    this.t = { ...LIVES_TIMINGS, ...timings };
    this.reset();
  }

  reset() {
    this.state = 'trocando';
    this.stalls = 0;
    this.lastT = null;
    this.tries = 0; // recargas seguidas sem o vídeo voltar
    this.reload = false;
  }

  /** → 'ao-vivo' | 'trocando' | 'encerrada' */
  observe(sample) {
    const s = cleanSample(sample);
    const air = cleanAir(sample?.air);
    const advancing = air !== false && s.playing && this.lastT !== null && s.t > this.lastT + 0.1;
    this.lastT = s.playing ? s.t : null;
    this.reload = false;
    if (advancing) {
      this.stalls = 0;
      this.tries = 0;
      this.state = 'ao-vivo';
    } else if (++this.stalls >= this.t.offlineSamples) {
      if (air === true ? this.stalls >= this.t.offlineSamples * 2 ** Math.min(2, Math.max(0, this.tries - 1)) : air === null && !this.tries) {
        // parada: recarrega a página (uma vez se não dá para saber se o canal está no ar; no ar, até voltar)
        this.tries++;
        this.reload = true;
        this.stalls = 0;
        this.lastT = null;
        this.state = 'trocando';
      } else {
        this.state = air === true ? 'trocando' : 'encerrada';
      }
    } else if (this.state === 'ao-vivo' && this.stalls >= 2) {
      this.state = 'trocando'; // travou: ainda conferindo
    }
    return this.state;
  }
}

/** Por que a amostra não mostra o vídeo andando (texto do registro de eventos). `raw` = resposta crua da sonda. */
export function sampleIssue(raw) {
  if (!raw || typeof raw !== 'object') return 'a página não respondeu';
  if (raw.air === false) return raw.playing === true ? 'canal offline, tocando reprise' : 'canal offline';
  if (raw.video !== true) return 'sem vídeo na página';
  if (raw.playing !== true) return 'vídeo pausado ou carregando';
  return 'vídeo parado';
}

/** Pontos de canal lidos da página ("1.234", "1,2 mil", "12.5K") → número, ou null se não parecer um saldo. */
export function parsePoints(raw) {
  if (typeof raw !== 'string' || raw.length > 16) return null;
  const m = /^([0-9][0-9.,\s]*?)\s*(k|mil|mi|m)?$/i.exec(raw.trim());
  if (!m) return null;
  const digits = m[1].replace(/\s/g, '');
  let n;
  if (m[2]) {
    n = Number.parseFloat(digits.replace(',', '.')) * (/^(k|mil)$/i.test(m[2]) ? 1e3 : 1e6);
  } else {
    n = Number.parseInt(digits.replace(/[.,]/g, ''), 10);
  }
  return Number.isFinite(n) && n >= 0 && n < 1e12 ? Math.round(n) : null;
}

/** Resposta da sonda (dado não confiável): vídeo (como antes), pontos e login, só tipos simples. */
export function cleanProbe(raw) {
  return {
    ...cleanSample(raw),
    points: parsePoints(raw?.points),
    login: raw?.login === true ? true : raw?.login === false ? false : null,
    air: cleanAir(raw?.air),
    ad: raw?.ad === true,
  };
}

/** Canal no ar segundo a página: true, false ou null (não dá para saber). */
function cleanAir(v) {
  return v === true || v === false ? v : null;
}

export function formatPoints(n) {
  if (!Number.isFinite(n)) return '';
  return n.toLocaleString('pt-BR');
}

/** Rótulo curto e explicação de cada estado (barra da live e lista). */
export function liveStateInfo(state, { recheckMin = LIVES_DEFAULTS.recheckMin, offline = null } = {}) {
  switch (state) {
    case 'ao-vivo':
      return { label: 'ao vivo', detail: 'Ao vivo: a página está aberta e o vídeo está andando.' };
    case 'trocando':
      return { label: 'conferindo…', detail: 'Conferindo: abrindo o canal ou esperando o vídeo voltar a andar.' };
    case 'encerrada':
      // 1.3.8: a página disse que o canal está offline (e se a Twitch está tocando um vídeo antigo nela)
      if (offline === 'reprise') return { label: 'offline (reprise)', detail: `Offline: a Twitch está tocando um vídeo antigo, não é ao vivo. Volta sozinha quando o canal entrar ao vivo (confere a cada ${recheckMin} min).` };
      if (offline === 'offline') return { label: 'offline', detail: `Offline: volta sozinha quando o canal entrar ao vivo (confere a cada ${recheckMin} min).` };
      return { label: 'encerrada', detail: `Encerrada: volta sozinha quando o canal entrar ao vivo (confere a cada ${recheckMin} min).` };
    case 'reserva':
      return { label: 'reserva', detail: 'Reserva: entra quando uma live de cima acabar (Ordem e reserva).' };
    case 'sem-vaga':
      return { label: 'sem vaga', detail: 'Sem vaga: o limite de lives abertas foi atingido.' };
    case 'pausada':
      return { label: 'pausada', detail: 'Pausada: "Pausar tudo" fechou as lives; volta ao retomar.' };
    case 'desligada':
      return { label: 'desligada', detail: 'Desligada: ligue para assistir.' };
    default:
      return { label: '', detail: '' };
  }
}

/** Contadores: { twitch, kick } = quantas lives cada aba tem; abertas = estados abertos. */
export function liveCounts(lives) {
  const out = { twitch: 0, kick: 0 };
  for (const it of lives?.items ?? []) if (out[it.platform] !== undefined) out[it.platform]++;
  return out;
}

export const OPEN_STATES = Object.freeze(['ao-vivo', 'trocando']);

/**
 * 1.3.5: contador das lives a partir do LiveManager.snapshot(): por conta de jogo e no total,
 * { total (configuradas), open (abertas, ao vivo ou não), live (abertas com o vídeo andando) }.
 * `platform`: a aba que a janela Lives deve abrir para a conta (a que tem mais lives ao vivo, depois abertas).
 */
export function tallyLives(snapshot) {
  const byAccount = {};
  const sum = { total: 0, open: 0, live: 0 };
  for (const [id, acc] of Object.entries(snapshot?.accounts ?? {})) {
    const t = { total: 0, open: 0, live: 0, platform: null };
    const score = { twitch: 0, kick: 0 };
    for (const [key, it] of Object.entries(acc?.items ?? {})) {
      const platform = key.split(':')[0];
      const live = Boolean(it?.open) && it.state === 'ao-vivo';
      t.total++;
      if (it?.open) t.open++;
      if (live) t.live++;
      if (platform in score) score[platform] += 1 + (it?.open ? 10 : 0) + (live ? 100 : 0);
    }
    if (!t.total) continue;
    t.platform = score.kick > score.twitch ? 'kick' : 'twitch';
    byAccount[id] = t;
    sum.total += t.total;
    sum.open += t.open;
    sum.live += t.live;
  }
  return { byAccount, sum };
}

/** Texto do contador "configuradas/abertas/ao vivo" e a explicação (dica do mouse e leitor de tela). */
export function liveTallyText(t) {
  if (!t?.total) return { text: '', title: '' };
  const n = (v, um, varios) => `${v} ${v === 1 ? um : varios}`;
  return {
    text: `${t.total}/${t.open}/${t.live}`,
    title: `${n(t.total, 'live configurada', 'lives configuradas')} · ${n(t.open, 'aberta', 'abertas')} · ${n(t.live, 'ao vivo', 'ao vivo')} agora`,
  };
}
