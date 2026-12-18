// Avisos no celular via ntfy (rodada 9; S36 em docs/SEGURANCA.md). Desligado por padrão.
// - Mesmos eventos dos alertas do Windows (alerts.js): caiu, travou, sem conexão, parou de tentar, voltou.
// - Um POST https://<servidor>/<tópico> com texto curto + cabeçalhos Title/Tags/Priority do ntfy. O aviso leva só o
//   nome da conta (ou "Conta N", se o usuário pedir) e o evento: nunca URL, cookie, IP ou dado do jogo.
// - Sessão em memória sem cookies, sem seguir redirecionamento, 10 s; no máximo 1 aviso por conta por evento a
//   cada 5 min e 30 por hora no total; nada durante "Pausar tudo" (o main não chama nada na pausa).
// - A rede passa só por ntfyPoster (exceção estreita no check-security). O resto é lógica pura testada em
//   test/rodada9.test.js.
import crypto from 'node:crypto';

export const NTFY_DEFAULT_SERVER = 'https://ntfy.sh';
export const TOPIC_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const NTFY_EVENTS = Object.freeze(['crashed', 'frozen', 'offline', 'gave-up', 'reloaded', 'up']);
export const NTFY_LIMITS = Object.freeze({ timeoutMs: 10_000, perKeyMs: 5 * 60_000, perHour: 30, testGapMs: 10_000 });
const TOPIC_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export class NtfyError extends Error {}

export function isValidTopic(t) {
  return typeof t === 'string' && TOPIC_RE.test(t);
}

/** Servidor do ntfy: só https, sem usuário/senha, caminho, consulta nem fragmento → "https://host[:porta]". */
export function normalizeServer(s) {
  if (typeof s !== 'string' || s.length > 200) return null;
  let u;
  try {
    u = new URL(s.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
  if (!u.hostname || !/^[a-z0-9.-]+$/.test(u.hostname) || u.hostname.startsWith('.') || u.hostname.endsWith('.')) return null;
  return u.origin;
}

/** "idlex-" + 20 caracteres [A-Za-z0-9] de crypto.randomBytes (sorteio sem viés). */
export function generateTopic(randomBytes = crypto.randomBytes) {
  let out = '';
  while (out.length < 20) {
    for (const b of randomBytes(32)) {
      if (b < 248 && out.length < 20) out += TOPIC_ALPHABET[b % 62];
    }
  }
  return `idlex-${out}`;
}

export function defaultPhone() {
  return { enabled: false, server: NTFY_DEFAULT_SERVER, topic: '', hideNames: false, events: Object.fromEntries(NTFY_EVENTS.map((e) => [e, true])) };
}

/** Config salvo (config.js): o que não for válido volta ao padrão; ligado sem tópico válido = desligado. */
export function sanitizePhone(raw) {
  const base = defaultPhone();
  const p = raw && typeof raw === 'object' ? raw : {};
  const topic = isValidTopic(p.topic) ? p.topic : '';
  const events = Object.fromEntries(NTFY_EVENTS.map((e) => [e, p.events?.[e] !== false]));
  return { enabled: p.enabled === true && topic !== '', server: normalizeServer(p.server) ?? base.server, topic, hideNames: p.hideNames === true, events };
}

/** Chave do evento (para filtro e limite): 'up' ou o status da queda. */
export function eventKey(ev) {
  return ev?.kind === 'up' ? 'up' : ev?.status;
}

/** Nome mostrado: o da conta (sem caracteres de controle, 40 no máximo) ou "Conta N" (posição na lista). */
export function accountLabel(config, id, hideNames) {
  const list = config?.accounts ?? [];
  const i = list.findIndex((a) => a.id === id);
  if (hideNames || i < 0) return `Conta ${i < 0 ? '?' : i + 1}`;
  const name = String(list[i].name ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 40);
  return name || `Conta ${i + 1}`;
}

const PHONE_TEXT = Object.freeze({
  crashed: { what: 'caiu', body: 'A página do jogo caiu. O IdleStack reabre sozinho.', tags: 'warning', priority: 'high' },
  frozen: { what: 'travou', body: 'O jogo parou de responder.', tags: 'warning', priority: 'high' },
  offline: { what: 'sem conexão', body: 'A página do jogo não carregou. O IdleStack tenta de novo sozinho.', tags: 'warning', priority: 'high' },
  'gave-up': { what: 'parou', body: 'A conta caiu muitas vezes e o IdleStack parou de tentar.', tags: 'rotating_light', priority: 'urgent' },
  reloaded: { what: 'recarregou sozinho', body: 'O jogo recarregou a página sozinho (provável desconexão do servidor).', tags: 'warning', priority: 'high' },
  up: { what: 'voltou', body: 'A conta está online de novo.', tags: 'white_check_mark', priority: 'default' },
});

/** Mensagem de um evento: { title, body, tags, priority } (só nome + evento). */
export function phoneMessage(ev, label) {
  const t = PHONE_TEXT[eventKey(ev)] ?? PHONE_TEXT.crashed;
  return { title: `IdleStack: ${label} ${t.what}`, body: t.body, tags: t.tags, priority: t.priority };
}

export function testMessage() {
  return { title: 'IdleStack: teste', body: 'Funcionou! Os avisos das suas contas vão chegar aqui.', tags: 'tada', priority: 'default' };
}

/** Cabeçalho HTTP só aceita ASCII: texto com acento vai em RFC 2047 (o ntfy decodifica). */
export function encodeHeader(v) {
  const s = String(v).replace(/[\r\n]/g, ' ');
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

/** Requisição pronta: { url, headers, body }. Servidor e tópico validados de novo aqui. */
export function buildNtfyRequest({ server, topic, msg }) {
  const origin = normalizeServer(server);
  if (!origin) throw new NtfyError('servidor inválido (use https://…)');
  if (!isValidTopic(topic)) throw new NtfyError('tópico inválido');
  return {
    url: `${origin}/${topic}`,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', Title: encodeHeader(msg.title), Tags: msg.tags, Priority: msg.priority },
    body: String(msg.body).slice(0, 300),
  };
}

/** Limite de taxa: 1 por chave a cada perKeyMs e perHour no total (janela deslizante de 1 h). */
export class RateLimiter {
  constructor({ perKeyMs = NTFY_LIMITS.perKeyMs, perHour = NTFY_LIMITS.perHour } = {}) {
    Object.assign(this, { perKeyMs, perHour });
    this.last = new Map();
    this.sent = [];
  }

  allow(key, now, gapMs = this.perKeyMs) {
    this.sent = this.sent.filter((t) => now - t < 3_600_000 && t <= now);
    const last = this.last.get(key);
    if (last !== undefined && now - last < gapMs && last <= now) return false;
    if (this.sent.length >= this.perHour) return false;
    this.last.set(key, now);
    this.sent.push(now);
    return true;
  }
}

/**
 * POST pela sessão em memória (sem cookies, sem cache, sem seguir redirecionamento) → status HTTP.
 * Única rede deste arquivo; o corpo da resposta é descartado.
 */
export const ntfyPoster = (net, ses) => ({ url, headers, body, timeoutMs = NTFY_LIMITS.timeoutMs }) =>
  new Promise((resolve, reject) => {
    const req = net.request({ url, method: 'POST', session: ses, credentials: 'omit', useSessionCookies: false, redirect: 'error', cache: 'no-store' });
    const timer = setTimeout(() => {
      req.abort();
      reject(new NtfyError('tempo esgotado'));
    }, timeoutMs);
    for (const [k, v] of Object.entries(headers)) req.setHeader(k, v);
    req.on('response', (res) => {
      clearTimeout(timer);
      res.on('data', () => {});
      res.on('error', () => {});
      resolve(res.statusCode);
    });
    req.on('error', () => {
      clearTimeout(timer);
      reject(new NtfyError('falha de rede'));
    });
    req.end(body);
  });

/**
 * Envio dos avisos. post({url, headers, body}) → status; getConfig() → config inteiro (phone + accounts).
 * `serverOverride` só em DEV (e2e com servidor local falso).
 */
export class PhoneNotifier {
  constructor({ post, getConfig, isPaused = () => false, now = () => Date.now(), serverOverride = null, limiter = new RateLimiter() }) {
    Object.assign(this, { post, getConfig, isPaused, now, serverOverride, limiter });
    this.log = []; // últimos envios (diagnóstico/e2e): { title, status }
  }

  enabled() {
    const p = sanitizePhone(this.getConfig()?.phone);
    return p.enabled;
  }

  async send(server, topic, msg) {
    const req = buildNtfyRequest({ server, topic, msg });
    if (this.serverOverride) req.url = `${new URL(this.serverOverride).origin}/${topic}`; // só DEV (e2e)
    const status = await this.post(req);
    this.log = [...this.log.slice(-19), { title: msg.title, status }];
    if (status < 200 || status >= 300) throw new NtfyError(`o servidor respondeu ${status}`);
    return status;
  }

  /** Eventos do AlertTracker ([{ id, kind, status }]). Devolve quantos avisos saíram. Erros são ignorados. */
  async notify(events) {
    const cfg = this.getConfig();
    const p = sanitizePhone(cfg?.phone);
    if (!p.enabled || this.isPaused()) return 0;
    let n = 0;
    for (const ev of events ?? []) {
      const key = eventKey(ev);
      if (!p.events[key]) continue;
      if (!this.limiter.allow(`${ev.id}:${key}`, this.now())) continue;
      try {
        await this.send(p.server, p.topic, phoneMessage(ev, accountLabel(cfg, ev.id, p.hideNames)));
        n++;
      } catch {
        // sem rede / servidor fora: o aviso do Windows continua; nada de repetir
      }
    }
    return n;
  }

  /** Botão "Enviar teste" (servidor e tópico do formulário, já validados). Erro sobe para a UI. */
  async test({ server, topic }) {
    if (this.isPaused()) throw new NtfyError('o IdleStack está pausado');
    if (!this.limiter.allow('test', this.now(), NTFY_LIMITS.testGapMs)) throw new NtfyError('espere alguns segundos para testar de novo');
    return this.send(server, topic, testMessage());
  }
}
