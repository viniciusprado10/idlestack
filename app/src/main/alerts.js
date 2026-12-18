// Alertas (rodada 6): avisos locais do Windows quando uma conta cai/trava/fica sem conexão/desiste de reconectar e
// quando volta. Só lógica pura (sem Electron): o main.js mostra as notificações. Testado em test/rodada6.test.js.
//
// Regras:
// - "precisa de atenção" = conta ligada no config com status offline, crashed, frozen ou gave-up (fora da pausa);
// - 'loading' é neutro (não muda o último estado conhecido); conta desligada/removida é esquecida, sem aviso;
// - os eventos esperam BATCH_MS para agrupar (várias contas caindo juntas = um resumo só); uma queda que volta
//   dentro dessa janela não avisa nada;
// - no máximo 1 aviso por conta a cada COOLDOWN_MS; o que chega antes fica guardado e sai depois, se ainda valer;
// - "voltou" só é avisado para quem teve a queda avisada;
// - durante a pausa nada é observado nem avisado (e a fila é descartada).

export const ALERT_STATUSES = Object.freeze(['offline', 'crashed', 'frozen', 'gave-up']);
export const COOLDOWN_MS = 5 * 60_000;
export const BATCH_MS = 3_000;

const DOWN_TEXT = Object.freeze({
  offline: { title: 'sem conexão', body: 'A página do jogo não carregou. O IdleStack tenta de novo sozinho.' },
  crashed: { title: 'caiu', body: 'A página do jogo caiu. O IdleStack reabre sozinho.' },
  frozen: { title: 'travou', body: 'O jogo parou de responder.' },
  'gave-up': { title: 'parou', body: 'A conta caiu muitas vezes e o IdleStack parou de tentar. Recarregue a conta.' },
  reloaded: { title: 'o jogo recarregou sozinho', body: 'O jogo recarregou a página sozinho, em geral porque perdeu a conexão com o servidor. Confira se voltou para a caçada.' },
});
/** 1.3.6: avisos de um acontecimento só (não são um estado da conta): cada um vale, respeitando o intervalo. */
export const ONE_SHOT = Object.freeze(['reloaded']);

export function alertsSettings(config) {
  const a = config?.alerts;
  return { enabled: a?.enabled !== false, sound: a?.sound === true };
}

/** Ids das contas ligadas que precisam de atenção (nenhuma durante a pausa). */
export function attentionIds(config, status, paused = false) {
  if (paused) return [];
  return (config?.accounts ?? []).filter((a) => a.running && ALERT_STATUSES.includes(status?.[a.id]?.status)).map((a) => a.id);
}

/** Tooltip da bandeja com contas precisando de atenção (null = usa o normal). */
export function attentionTooltip(n) {
  if (!n) return null;
  return `IdleStack: ${n} ${n === 1 ? 'precisa' : 'precisam'} de atenção`;
}

/** Texto de uma notificação; `events` = [{ id, name, kind: 'down'|'up', status }] (já elegíveis). */
export function alertText(events) {
  if (events.length === 1) {
    const [e] = events;
    if (e.kind === 'up') return { title: `${e.name}: voltou`, body: 'A conta está online de novo.', accountId: e.id };
    const t = DOWN_TEXT[e.status] ?? DOWN_TEXT.crashed;
    return { title: `${e.name}: ${t.title}`, body: t.body, accountId: e.id };
  }
  const down = events.filter((e) => e.kind === 'down');
  const up = events.filter((e) => e.kind === 'up');
  const names = (list) => list.map((e) => e.name).join(', ');
  const lines = [];
  if (down.length) lines.push(`Com problema: ${names(down)}.`);
  if (up.length) lines.push(`Voltaram: ${names(up)}.`);
  const title = down.length
    ? `IdleStack: ${down.length} ${down.length === 1 ? 'conta precisa' : 'contas precisam'} de atenção`
    : `IdleStack: ${up.length} contas voltaram`;
  return { title, body: lines.join(' '), accountId: (down[0] ?? up[0]).id };
}

export class AlertTracker {
  constructor({ cooldownMs = COOLDOWN_MS, batchMs = BATCH_MS } = {}) {
    this.cooldownMs = cooldownMs;
    this.batchMs = batchMs;
    this.known = new Map(); // id → último estado firme: 'ok' | status de ALERT_STATUSES
    this.queue = new Map(); // id → { kind, status, at }
    this.notified = new Map(); // id → { kind, status, at } do último aviso mostrado
  }

  /** Recebe o estado atual (a cada mudança). Não avisa nada: só enfileira (ver flush). */
  observe({ config, status, paused = false, now = Date.now() }) {
    if (paused) {
      this.known.clear();
      this.queue.clear();
      return;
    }
    const live = new Set();
    for (const acc of config?.accounts ?? []) {
      if (!acc.running) continue;
      live.add(acc.id);
      const s = status?.[acc.id]?.status;
      const firm = s === 'ok' ? 'ok' : ALERT_STATUSES.includes(s) ? s : null;
      if (!firm) continue; // carregando / sem página: mantém o anterior
      const prev = this.known.get(acc.id);
      if (prev === firm) continue;
      this.known.set(acc.id, firm);
      if (firm === 'ok') {
        if (prev === undefined) continue; // primeira notícia já ok: nada a dizer
        this.queue.set(acc.id, { kind: 'up', status: 'ok', at: this.queue.get(acc.id)?.at ?? now });
      } else {
        this.queue.set(acc.id, { kind: 'down', status: firm, at: this.queue.get(acc.id)?.at ?? now });
      }
    }
    for (const id of [...this.known.keys()]) if (!live.has(id)) this.known.delete(id);
    for (const id of [...this.queue.keys()]) if (!live.has(id)) this.queue.delete(id);
    for (const id of [...this.notified.keys()]) if (!(config?.accounts ?? []).some((a) => a.id === id)) this.notified.delete(id);
  }

  /**
   * 1.3.6: acontecimento pontual (ex.: 'reloaded', o jogo recarregou sozinho) numa conta ligada. Não muda o estado
   * conhecido; entra na fila como queda (sem passar por cima de uma queda de verdade já na fila).
   */
  noteEvent(id, status, now = Date.now()) {
    if (!ONE_SHOT.includes(status)) return;
    const queued = this.queue.get(id);
    if (queued?.kind === 'down' && !ONE_SHOT.includes(queued.status)) return;
    this.queue.set(id, { kind: 'down', status, at: queued?.at ?? now });
  }

  /** O evento ainda vale e não repete o último aviso? */
  worth(id, ev) {
    if (ONE_SHOT.includes(ev.status)) return true;
    const last = this.notified.get(id);
    if (ev.kind === 'up') return last?.kind === 'down';
    return !(last?.kind === 'down' && last.status === ev.status);
  }

  /** Quando chamar flush de novo (ms absolutos) ou null. */
  nextFlushAt() {
    let next = null;
    for (const [id, ev] of this.queue) {
      const last = this.notified.get(id);
      const t = Math.max(ev.at + this.batchMs, last ? last.at + this.cooldownMs : 0);
      if (next === null || t < next) next = t;
    }
    return next;
  }

  /**
   * Devolve no máximo uma notificação ({ title, body, accountId }) ou null.
   * `names` = id → nome atual; `enabled` false descarta a fila (alertas desligados).
   */
  flush({ now = Date.now(), names = {}, enabled = true } = {}) {
    if (!enabled) {
      this.queue.clear();
      return null;
    }
    const ready = [];
    for (const [id, ev] of this.queue) {
      if (!this.worth(id, ev)) {
        this.queue.delete(id);
        continue;
      }
      if (now - ev.at < this.batchMs) continue;
      const last = this.notified.get(id);
      if (last && now - last.at < this.cooldownMs) continue; // fica para depois do intervalo
      ready.push({ id, name: names[id] ?? 'Conta', ...ev });
    }
    if (!ready.length) return null;
    for (const e of ready) {
      this.queue.delete(e.id);
      this.notified.set(e.id, { kind: e.kind, status: e.status, at: now });
    }
    // as quedas primeiro (o clique leva à primeira delas)
    ready.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'down' ? -1 : 1));
    // rodada 9: os eventos um a um vão também para os avisos no celular (notify-ntfy.js)
    return { ...alertText(ready), events: ready.map(({ id, kind, status }) => ({ id, kind, status })) };
  }
}
