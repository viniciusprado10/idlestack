// Recursos por conta (RAM/CPU) e otimização de memória: formatação e validação puras (sem DOM, sem Electron).
// Textos em português do Brasil, com vírgula decimal.

export const MEM_LIMIT_MIN = 256;
export const MEM_LIMIT_MAX = 16384;
/** Sugestões do campo "Limite de RAM (MB)". */
export const MEM_LIMIT_SUGGESTIONS = [512, 768, 1024, 1536, 2048];
/** Sugestões do campo de endereço do jogo. */
export const URL_SUGGESTIONS = ['https://pokeidle.io/app'];

export const LEVELS = ['ok', 'warn', 'over'];
/** Fração do limite a partir da qual a conta fica "perto do limite" (mesma regra do main). */
export const WARN_RATIO = 0.8;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// ---------------------------------------------------------------- números

/** Número com `digits` casas e vírgula decimal; ",0" final é omitido (1 → "1", 1.25 → "1,3"). */
export function formatDecimal(n, digits = 1) {
  const v = num(n);
  if (v === null) return '—';
  let fixed = (Math.abs(v) < 0.5 * 10 ** -digits ? 0 : v).toFixed(digits);
  if (fixed.includes('.')) fixed = fixed.replace(/0+$/, '').replace(/\.$/, '');
  return fixed.replace('.', ',');
}

/** MB legível: "412 MB"; a partir de 1024 MB vira GB com uma casa ("1,2 GB"). Inválido → "—". */
export function formatMB(mb) {
  const v = num(mb);
  if (v === null || v < 0) return '—';
  if (Math.round(v) < 1024) return `${Math.round(v)} MB`;
  return `${formatDecimal(v / 1024, 1)} GB`;
}

/** CPU em % da máquina: abaixo de 10% com uma casa ("0,4%", "3%"); acima, inteiro ("12%"). */
export function formatCpu(cpu) {
  const v = num(cpu);
  if (v === null || v < 0) return '—';
  return v < 10 ? `${formatDecimal(v, 1)}%` : `${Math.round(v)}%`;
}

/** "RAM 412 MB · CPU 3%". */
export function formatUsage(sample) {
  return `RAM ${formatMB(sample?.ramMB)} · CPU ${formatCpu(sample?.cpu)}`;
}

// ---------------------------------------------------------------- nível e limite

/** Nível de cor: `warn` ≥ 80% do limite, `over` > limite; sem limite (ou sem medida) = `ok`. */
export function usageLevel(ramMB, limitMB) {
  const ram = num(ramMB);
  const limit = num(limitMB);
  if (ram === null || limit === null || limit <= 0) return 'ok';
  if (ram > limit) return 'over';
  if (ram >= limit * WARN_RATIO) return 'warn';
  return 'ok';
}

/** Texto do nível, para não depender só da cor (leitor de tela, dica). */
export function levelText(level, limitMB) {
  const limit = isValidMemLimit(limitMB) ? ` de ${formatMB(limitMB)}` : '';
  if (level === 'over') return `acima do limite${limit}`;
  if (level === 'warn') return `perto do limite${limit}`;
  return '';
}

/** Ícone curto do nível (acompanha a cor). */
export function levelIcon(level) {
  if (level === 'over') return '⚠';
  if (level === 'warn') return '▲';
  return '';
}

export function isValidMemLimit(v) {
  return Number.isInteger(v) && v >= MEM_LIMIT_MIN && v <= MEM_LIMIT_MAX;
}

/** Limite salvo numa conta/config: inteiro válido ou null. */
export function normalizeMemLimit(v) {
  return isValidMemLimit(v) ? v : null;
}

/** Valor inicial do campo no diálogo: "" para sem limite. */
export function memLimitInputValue(v) {
  return isValidMemLimit(v) ? String(v) : '';
}

export const MEM_LIMIT_ERROR_NUMBER =
  'Use um número inteiro de MB (ex.: 1024) ou deixe vazio para não ter limite.';
export const MEM_LIMIT_ERROR_RANGE =
  `O limite de RAM precisa ficar entre ${MEM_LIMIT_MIN} e ${MEM_LIMIT_MAX} MB (ou vazio para não ter limite).`;

/**
 * Lê o campo "Limite de RAM (MB)". Vazio → sem limite (null). Aceita "1024", "1 024" e "1.024".
 * Devolve `{ ok: true, value }` ou `{ ok: false, error }`.
 */
export function parseMemLimit(raw) {
  const text = String(raw ?? '').replace(/[\s ]+/g, '').replace(/mb$/i, '');
  if (text === '') return { ok: true, value: null };
  let digits = text;
  if (/^\d{1,3}(\.\d{3})+$/.test(digits)) digits = digits.replaceAll('.', '');
  if (!/^\d+$/.test(digits)) return { ok: false, error: MEM_LIMIT_ERROR_NUMBER };
  const value = Number(digits);
  if (!isValidMemLimit(value)) return { ok: false, error: MEM_LIMIT_ERROR_RANGE };
  return { ok: true, value };
}

// ---------------------------------------------------------------- tempo

/** "agora mesmo", "há 3 min", "há 2 h", "há 1 dia", "há 4 dias". */
export function formatAgo(at, now = Date.now()) {
  const t = num(at);
  const n = num(now);
  if (t === null || n === null) return '';
  const s = Math.max(0, (n - t) / 1000);
  if (s < 45) return 'agora mesmo';
  const min = Math.max(1, Math.round(s / 60));
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'há 1 dia' : `há ${d} dias`;
}

// ---------------------------------------------------------------- otimização

/** Quanto a otimização liberou (MB, nunca negativo) ou null se não há medidas. */
export function freedMB(result) {
  const before = num(result?.beforeMB);
  const after = num(result?.afterMB);
  if (before === null || after === null) return null;
  return Math.max(0, before - after);
}

/** Resultado curto: "liberou 120 MB" / "nada para liberar" / "conta reiniciada, liberou 1,1 GB". */
export function optimizationText(result) {
  const freed = freedMB(result);
  let text;
  if (freed === null) text = 'concluída';
  else if (Math.round(freed) < 1) text = 'nada para liberar';
  else text = `liberou ${formatMB(freed)}`;
  return result?.mode === 'full' ? `conta reiniciada, ${text}` : text;
}

/** Dica do botão 🧹 com o último resultado e há quanto tempo. */
export function optimizeTooltip(last, now = Date.now()) {
  const head = 'Otimizar memória (não recarrega o jogo)';
  if (!last || typeof last !== 'object' || num(last.at) === null) return head;
  const who = last.reason === 'auto' ? 'automática' : 'manual';
  return `${head}\nÚltima (${who}): ${optimizationText(last)} ${formatAgo(last.at, now)}`;
}

/** Contas que "Otimizar todas" percorre: as ligadas, na ordem da lista; a conta em foco vai por último. */
export function optimizeAllTargets(config) {
  const ids = (config?.accounts ?? []).filter((a) => a.running).map((a) => a.id);
  const focused = config?.focusedId;
  return ids.includes(focused) ? [...ids.filter((x) => x !== focused), focused] : ids;
}

/** "Otimizando 2/5…" (done = quantas já terminaram). */
export function optimizeAllProgress(done, total) {
  return `Otimizando ${Math.min(done + 1, total)}/${total}…`;
}

/**
 * Resumo de "Otimizar todas". `results` = lista de `{ result }` ou `{ error }`.
 * Ex.: "Liberou 340 MB em 3 contas", "Liberou 120 MB em 1 conta (1 falhou)".
 */
export function optimizeAllSummary(results) {
  const list = Array.isArray(results) ? results : [];
  const ok = list.filter((r) => r && r.result);
  const failed = list.length - ok.length;
  const total = ok.reduce((s, r) => s + (freedMB(r.result) ?? 0), 0);
  if (list.length === 0) return 'Nenhuma conta ligada para otimizar';
  const contas = (n) => (n === 1 ? '1 conta' : `${n} contas`);
  const parts = ok.length ? `Liberou ${formatMB(total)} em ${contas(ok.length)}` : 'Nenhuma conta otimizada';
  return failed ? `${parts} (${failed === 1 ? '1 falhou' : `${failed} falharam`})` : parts;
}

// ---------------------------------------------------------------- evento `metrics`

function sample(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ramMB = num(raw.ramMB);
  const cpu = num(raw.cpu);
  if (ramMB === null && cpu === null) return null;
  return { ramMB, cpu };
}

/**
 * Valida o evento `metrics` do main: números inválidos viram null, `level` desconhecido é recalculado.
 * Devolve `{ at, cores, app, accounts: { [id]: { ramMB, cpu, limitMB, level } } }` ou null.
 */
export function normalizeMetrics(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const accounts = {};
  const src = raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {};
  for (const [id, m] of Object.entries(src)) {
    const s = sample(m);
    if (!s) continue;
    const limitMB = normalizeMemLimit(m.limitMB);
    const level = LEVELS.includes(m.level) ? m.level : usageLevel(s.ramMB, limitMB);
    accounts[id] = { ...s, limitMB, level };
  }
  return { at: num(raw.at), cores: num(raw.cores), app: sample(raw.app), accounts };
}

/** Descrição completa de uma conta para dica/leitor de tela. */
export function usageDescription(m) {
  if (!m) return '';
  const lvl = levelText(m.level, m.limitMB);
  const limit = isValidMemLimit(m.limitMB) ? `limite ${formatMB(m.limitMB)}` : 'sem limite de RAM';
  return `${formatUsage(m)} (${lvl || limit})`;
}
