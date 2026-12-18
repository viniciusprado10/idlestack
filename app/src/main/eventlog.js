// Registro de eventos por conta (1.3.2): para descobrir por que um jogo desconecta. Fica SÓ no computador
// (userData/eventos.log, uma linha JSON por evento, no máximo ~1 MB + 1 arquivo anterior). Nada sai da máquina.
// Guarda apenas: hora, id da conta, tipo e um detalhe curto. Endereços entram sem ?consulta e sem #fragmento
// (é onde costumam ir tokens); nunca cookies, conteúdo da página ou o que é digitado.
import fs from 'node:fs';
import path from 'node:path';

export const EVENT_FILE = 'eventos.log';
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_PER_ACCOUNT = 300;
export const MAX_GLOBAL = 200;
/** Mesmo evento repetido na mesma conta dentro desta janela vira um só (com "×N"). */
export const COLLAPSE_MS = 2_000;
const MAX_DETAIL = 200;

/** Texto curto de cada tipo (a tela do registro e o texto copiado usam). */
export const EVENT_LABEL = Object.freeze({
  ligada: 'Conta ligada',
  desligada: 'Conta desligada',
  carregou: 'Página carregada',
  rota: 'Página mudou (sem recarregar)',
  'falha-carregar': 'Falha ao carregar',
  caiu: 'Página caiu',
  desistiu: 'Caiu muitas vezes: parou de tentar',
  travou: 'Página travou',
  voltou: 'Página voltou a responder',
  recarregar: 'Recarregada por você',
  'recarregou-sozinha': 'O jogo recarregou a página sozinho (desconexão?)',
  reiniciada: 'Reiniciada (processo novo)',
  otimizada: 'Otimização',
  conexao: 'Jogo abriu conexão com o servidor',
  'conexao-erro': 'Conexão com o servidor falhou',
  'dados-limpos': 'Dados da conta limpos',
  'modo-jogo': 'Modo jogo',
  live: 'Live',
  pausa: 'Pausar tudo',
  sistema: 'Windows',
  app: 'IdleStack',
});

/** Endereço sem consulta, fragmento, usuário e senha; outros esquemas viram só o esquema. */
export function safeUrl(url) {
  try {
    const u = new URL(String(url ?? ''));
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return u.protocol;
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '';
  }
}

function clean(detail) {
  return String(detail ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .slice(0, MAX_DETAIL);
}

function validEntry(e) {
  return e && typeof e.at === 'number' && typeof e.type === 'string' && (e.id === null || typeof e.id === 'string');
}

/** "14/12 18:03:07" no horário local. */
export function formatTime(at) {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Uma linha legível por evento (mais recente primeiro), para copiar e colar numa conversa. */
export function formatEvents(entries, title = '') {
  const lines = entries.map((e) => {
    const n = e.count > 1 ? ` (×${e.count})` : '';
    const scope = e.id === null ? ' [geral]' : '';
    return `${formatTime(e.at)}  ${EVENT_LABEL[e.type] ?? e.type}${scope}${e.detail ? ` — ${e.detail}` : ''}${n}`;
  });
  return [title, ...lines].filter(Boolean).join('\n');
}

export class EventLog {
  /** `dir`: pasta do arquivo (userData); null = só em memória (testes). */
  constructor({ dir = null, now = () => Date.now(), fsImpl = fs } = {}) {
    this.now = now;
    this.fs = fsImpl;
    this.file = dir ? path.join(dir, EVENT_FILE) : null;
    this.byAccount = new Map(); // id → eventos (mais antigo primeiro)
    this.global = [];
    this.load();
  }

  /** Recupera o fim do arquivo (eventos de antes de o app reiniciar ou cair). */
  load() {
    if (!this.file) return;
    let text = '';
    try {
      const fd = this.fs.openSync(this.file, 'r');
      try {
        const size = this.fs.fstatSync(fd).size;
        const len = Math.min(size, MAX_FILE_BYTES);
        const buf = Buffer.alloc(len);
        this.fs.readSync(fd, buf, 0, len, size - len);
        text = buf.toString('utf8');
      } finally {
        this.fs.closeSync(fd);
      }
    } catch {
      return; // ainda não existe
    }
    for (const line of text.split('\n')) {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue; // linha cortada no começo do trecho lido
      }
      if (!validEntry(e)) continue;
      const entry = { at: e.at, id: e.id, type: e.type, detail: clean(e.detail), count: Number(e.count) > 1 ? Math.round(e.count) : 1 };
      // o mesmo evento repetido foi regravado com a contagem nova: fica só a última versão
      const last = this.listFor(entry.id).at(-1);
      if (last && entry.count > 1 && last.type === entry.type && last.detail === entry.detail && entry.at - last.at <= COLLAPSE_MS) {
        last.count = entry.count;
        last.at = entry.at;
      } else this.push(entry);
    }
  }

  listFor(id) {
    if (id === null) return this.global;
    let list = this.byAccount.get(id);
    if (!list) this.byAccount.set(id, (list = []));
    return list;
  }

  push(entry) {
    const list = this.listFor(entry.id);
    list.push(entry);
    const max = entry.id === null ? MAX_GLOBAL : MAX_PER_ACCOUNT;
    if (list.length > max) list.splice(0, list.length - max);
  }

  /** Registra. `id` null = evento geral (Modo jogo, pausa, Windows), que aparece no registro de toda conta. */
  add(id, type, detail = '') {
    if (id !== null && typeof id !== 'string') return null;
    const entry = { at: this.now(), id, type: String(type), detail: clean(detail), count: 1 };
    const list = this.listFor(id);
    const last = list.at(-1);
    if (last && last.type === entry.type && last.detail === entry.detail && entry.at - last.at <= COLLAPSE_MS) {
      last.count++;
      last.at = entry.at;
      this.write({ ...last });
      return last;
    }
    this.push(entry);
    this.write(entry);
    return entry;
  }

  write(entry) {
    if (!this.file) return;
    try {
      let size = 0;
      try {
        size = this.fs.statSync(this.file).size;
      } catch {}
      if (size > MAX_FILE_BYTES) this.fs.renameSync(this.file, `${this.file}.1`); // substitui o anterior
      this.fs.appendFileSync(this.file, `${JSON.stringify(entry)}\n`);
    } catch {
      // disco cheio/sem permissão: o registro em memória continua
    }
  }

  /** Eventos da conta + gerais, mais recente primeiro. */
  list(id, { limit = MAX_PER_ACCOUNT + MAX_GLOBAL } = {}) {
    return [...(this.byAccount.get(id) ?? []).slice().reverse(), ...this.global.slice().reverse()]
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
      .map((e) => ({ ...e }));
  }

  /** Conta removida: some da memória (o arquivo envelhece sozinho). */
  forget(id) {
    this.byAccount.delete(id);
  }
}
