// Extensões nas contas: instalação (loja/arquivo/pasta), liga/desliga por conta, bloqueio de hosts e
// janelas de página da extensão. Cada extensão só é carregada nas partições das contas em que foi ligada
// (S21/S27). Usa só a API pública do Electron; coberto por e2e/extensoes.spec.js.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BrowserWindow, dialog, net, session } from 'electron';
import { checkStoreUpdates, DownloadError, downloadCrx, parseStoreInput, sessionFetcher, DOWNLOAD_LIMITS } from './download.js';
import { ExtensionLibrary, PackageError, pendingFromCrx, treeHash } from './package.js';
import { compareVersions, folderUpdateDecision, newerVersions, permissionDiff, shouldCheckStore } from './updates.js';
import { MAX_EXTENSIONS, MAX_EXTENSIONS_PER_ACCOUNT, sanitizeHostList } from '../config.js';
import { blockedHostPatterns, hardenExtensionPageContents, webPrefsForExtensionPage } from '../security.js';
import { protectedRequestPatterns, shouldCancelRequest } from './protect.js';
import { quietWindowOptions, revealWindow } from '../quiet.js';
import { dangerConfirmDialog } from './manifest.js';

export class ExtensionError extends Error {}

const PENDING_TTL_MS = 20 * 60_000;
const MAX_PENDING = 4;
const MAX_PENDING_BYTES = 256 * 1024 * 1024;

export { compareVersions };
/** Pasta de origem: espera a pasta parar de mudar (editor salvando vários arquivos) antes de reinstalar. */
export const FOLDER_DEBOUNCE_MS = 2_000;
const DOWNLOAD_PARTITION = 'multideck-download'; // em memória: sem cookies nem cache gravados

function fail(msg) {
  throw new ExtensionError(msg);
}

export class ExtensionManager {
  /**
   * dir: userData/extensions; getConfig(); updateConfig(mutator); sessionFor(accountId) (sessão já configurada);
   * isRunning(accountId); reloadAccount(accountId); getWin(); onChange().
   * askDanger({ action, name, danger, account }) → Promise<boolean>: confirmação de acesso perigoso; o padrão é a
   * caixa NATIVA do main (auditoria rodada 8, achado 6). O `confirmDanger` que a UI manda não decide nada.
   */
  constructor({ dir, getConfig, updateConfig, sessionFor, isRunning, reloadAccount, getWin, onChange, isPaused, askDanger }) {
    this.library = new ExtensionLibrary(dir);
    this.getConfig = getConfig;
    this.updateConfig = updateConfig;
    this.sessionFor = sessionFor;
    this.isRunning = isRunning;
    this.reloadAccount = reloadAccount;
    this.getWin = getWin;
    this.onChange = onChange ?? (() => {});
    this.pending = new Map(); // token → { pending, at }
    this.queues = new Map(); // accountId → Promise (aplicações em fila)
    this.errors = new Map(); // `${extId}` → texto do último erro de carga
    this.windows = new Map(); // `${accountId}:${extId}` → BrowserWindow
    this.metaCache = new Map();
    this.loadedHash = new Map(); // `${conta}:${ext}` → "versão#treeHash" carregado na sessão
    this.isPaused = isPaused ?? (() => false);
    this.updates = new Map(); // extId → atualização pendente { kind: 'folder'|'store', version, diff, hash?, error? }
    this.folderNotes = new Map(); // extId → { kind: 'updated'|'missing'|'error', at, text }
    this.watchers = new Map(); // extId → { path, watcher }
    this.debounce = new Map(); // extId → timer
    this.folderQueue = new Map(); // extId → Promise (verificações da mesma pasta em fila)
    this.storeCheck = { running: null, error: null };
    this.askDanger = askDanger ?? ((opts) => this.nativeDangerConfirm(opts));
  }

  /** Caixa de confirmação nativa (fora da UI): a UI comprometida não instala nem liga acesso perigoso sozinha. */
  async nativeDangerConfirm(opts) {
    const win = this.getWin();
    const box = dangerConfirmDialog(opts);
    const { response } = win ? await dialog.showMessageBox(win, box) : await dialog.showMessageBox(box);
    return response === 1;
  }

  /** Na partida: apaga pastas de extensões que saíram do config e confere as pastas de origem. */
  start() {
    this.library.purge(new Set(this.getConfig().extensions.map((e) => e.id)));
    this.migrateSourcePaths();
    this.syncWatchers();
    for (const ext of this.getConfig().extensions) if (ext.autoUpdate) this.checkFolder(ext.id).catch(() => {});
  }

  /**
   * Instalações por pasta anteriores a esta versão não guardavam a origem: a pasta é achada pela chave local
   * (local-keys.json, gerada pelo próprio app por pasta) e a atualização automática fica ligada.
   */
  migrateSourcePaths() {
    const missing = this.getConfig().extensions.filter((e) => !e.sourcePath && this.meta(e.id, e.version)?.source === 'folder');
    if (!missing.length) return;
    const found = this.library.foldersByLocalKey();
    const hits = missing.filter((e) => found.has(e.id));
    if (!hits.length) return;
    this.updateConfig((d) => {
      for (const item of d.extensions) {
        if (!item.sourcePath && found.has(item.id) && hits.some((h) => h.id === item.id)) {
          item.sourcePath = found.get(item.id);
          item.autoUpdate = true;
        }
      }
    });
  }

  /** Tique periódico do main: religa observadores de pasta e verifica a loja se for a hora (1×/dia). */
  tick() {
    this.syncWatchers();
    for (const ext of this.getConfig().extensions) {
      // pasta que sumiu (sem observador): confere se voltou
      if (ext.autoUpdate && !this.watchers.has(ext.id)) this.checkFolder(ext.id).catch(() => {});
    }
    return this.checkStore().catch(() => {});
  }

  // ---------------------------------------------------------------- estado para a UI

  meta(id, version) {
    const key = `${id}@${version}`;
    if (!this.metaCache.has(key)) this.metaCache.set(key, this.library.readMeta(id, version));
    return this.metaCache.get(key);
  }

  /** { [extId]: { report resumido, error, page } } (vai no `state`). */
  info() {
    const out = {};
    for (const ext of this.getConfig().extensions) {
      const r = this.meta(ext.id, ext.version)?.report ?? null;
      out[ext.id] = {
        description: r?.description ?? '',
        shortName: r?.shortName ?? '',
        actionTitle: r?.actionTitle ?? '',
        permissions: r?.permissions ?? [],
        hosts: r?.hosts ?? [],
        mainWorld: Boolean(r?.mainWorld),
        danger: r?.danger ?? [],
        warnings: r?.warnings ?? [],
        codeHosts: r?.codeHosts ?? [],
        offeredBlock: [...new Set([...(r?.suggestedBlock ?? []), ...(r?.offeredBlock ?? [])])],
        pages: r?.pages ?? [],
        page: ext.page ?? r?.page ?? null,
        compat: Boolean(r?.compat),
        source: r?.source ?? null,
        storeSigned: Boolean(r?.storeSigned),
        error: this.errors.get(ext.id) ?? null,
        sourcePath: ext.sourcePath ?? null,
        autoUpdate: ext.autoUpdate === true,
        update: this.updateInfo(ext.id),
        folderNote: this.folderNotes.get(ext.id) ?? null,
      };
    }
    return out;
  }

  updateInfo(id) {
    const up = this.updates.get(id);
    if (!up) return null;
    const d = up.diff ?? { permissions: [], hosts: [], danger: [], mainWorld: false };
    return {
      kind: up.kind,
      version: up.version,
      permissions: d.permissions,
      hosts: d.hosts,
      danger: d.danger,
      mainWorld: d.mainWorld,
      needsConfirm: d.danger.length > 0 || (up.danger ?? []).length > 0,
      error: up.error ?? null,
    };
  }

  /** Estado da verificação da loja (vai no `state`). */
  updateStatus() {
    return {
      checking: Boolean(this.storeCheck.running),
      error: this.storeCheck.error,
      lastCheck: this.getConfig().extensionUpdates?.lastCheck ?? null,
      hasStore: this.storeExtensions().length > 0,
    };
  }

  pageOf(ext) {
    const r = this.meta(ext.id, ext.version)?.report;
    const page = ext.page ?? r?.page ?? null;
    return page && (r?.pages ?? []).includes(page) ? page : null;
  }

  // ---------------------------------------------------------------- carga nas sessões

  enabledFor(accountId) {
    return this.getConfig().extensions.filter((e) => e.enabledAccounts.includes(accountId));
  }

  /** Fila por conta: aplicações na mesma partição nunca se sobrepõem. */
  prepare(accountId, opts) {
    const prev = this.queues.get(accountId) ?? Promise.resolve();
    const next = prev.then(() => this.apply(accountId, opts)).catch(() => {});
    this.queues.set(accountId, next);
    return next;
  }

  /**
   * Deixa a sessão da conta com exatamente as extensões ligadas nela (e o bloqueio de hosts delas).
   * `load: false` (conta parada): só descarrega o que saiu, sem carregar nada (B2, auditoria rodada 4).
   * Compara versão E treeHash: reinstalar a mesma versão com outros arquivos recarrega (B8).
   */
  async apply(accountId, { load = true } = {}) {
    const ses = this.sessionFor(accountId);
    const wanted = this.enabledFor(accountId);
    const wantedHash = new Map(wanted.map((e) => [e.id, `${e.version}#${this.meta(e.id, e.version)?.treeHash ?? ''}`]));
    for (const loaded of ses.extensions.getAllExtensions()) {
      const key = `${accountId}:${loaded.id}`;
      if (wantedHash.get(loaded.id) !== this.loadedHash.get(key)) {
        ses.extensions.removeExtension(loaded.id);
        this.loadedHash.delete(key);
        this.closeWindow(accountId, loaded.id);
      }
    }
    if (!load) {
      this.applyBlocked(accountId, ses, wanted);
      return;
    }
    for (const ext of wanted) {
      if (ses.extensions.getExtension(ext.id)) continue;
      if (!this.library.verify(ext.id, ext.version)) {
        this.errors.set(ext.id, 'os arquivos da extensão foram alterados ou sumiram; reinstale');
        continue;
      }
      // S33: cópia instalada antes da proteção ganha o manifest protegido (já verificada acima)
      const newHash = this.library.ensureProtected(ext.id, ext.version);
      if (newHash) {
        this.metaCache.delete(`${ext.id}@${ext.version}`);
        wantedHash.set(ext.id, `${ext.version}#${newHash}`);
      }
      try {
        const loaded = await ses.extensions.loadExtension(this.library.versionDir(ext.id, ext.version), { allowFileAccess: false });
        if (loaded.id !== ext.id) {
          ses.extensions.removeExtension(loaded.id);
          this.errors.set(ext.id, 'o Electron gerou outro ID para a extensão');
          continue;
        }
        this.loadedHash.set(`${accountId}:${ext.id}`, wantedHash.get(ext.id));
        this.errors.delete(ext.id);
      } catch (err) {
        this.errors.set(ext.id, `não carregou: ${String(err?.message ?? err).slice(0, 200)}`);
      }
    }
    this.applyBlocked(accountId, ses, wanted);
  }

  /**
   * Bloqueio de hosts: união dos `blockedHosts` das extensões ligadas na conta + proteção fixa das páginas de
   * login do Google contra requisições de extensão (S33). O Electron tem um só `onBeforeRequest` por sessão: os
   * dois vivem no mesmo filtro. Nunca toca em cabeçalhos (S5).
   */
  applyBlocked(accountId, ses, wanted = this.enabledFor(accountId)) {
    const hosts = sanitizeHostList([...new Set(wanted.flatMap((e) => e.blockedHosts))].slice(0, 256));
    if (!wanted.length) {
      ses.webRequest.onBeforeRequest(null);
      return;
    }
    const urls = [...blockedHostPatterns(hosts), ...protectedRequestPatterns()];
    ses.webRequest.onBeforeRequest({ urls }, (details, cb) => cb({ cancel: shouldCancelRequest(details, hosts) }));
  }

  /** Reaplica nas contas ligadas e recarrega a página das que mudaram. Devolve as contas recarregadas. */
  async reapply(accountIds) {
    const reloaded = [];
    for (const id of accountIds) {
      if (!this.isRunning(id)) {
        // conta parada: tira da sessão o que foi desligado (o service worker não acorda mais nela)
        if (this.hasLoaded(id)) await this.prepare(id, { load: false });
        continue;
      }
      await this.prepare(id);
      this.reloadAccount(id);
      reloaded.push(id);
    }
    this.onChange();
    return reloaded;
  }

  // ---------------------------------------------------------------- instalação

  prunePending() {
    const now = Date.now();
    for (const [t, p] of this.pending) if (now - p.at > PENDING_TTL_MS) this.pending.delete(t);
  }

  /** Baixa (loja) ou lê (arquivo/pasta), verifica e devolve { token, report } para o usuário decidir. null = cancelou. */
  async analyze({ source, input }) {
    this.prunePending();
    let pending;
    try {
      if (source === 'store') {
        const id = parseStoreInput(input);
        if (!id) fail('cole o link da Chrome Web Store ou o ID da extensão (32 letras de a a p)');
        pending = await this.downloadStore(id);
      } else if (source === 'file') {
        const file = await this.pick({ properties: ['openFile'], filters: [{ name: 'Extensão do Chrome (.crx)', extensions: ['crx'] }] });
        if (!file) return null;
        const st = fs.statSync(file);
        if (!st.isFile() || st.size > DOWNLOAD_LIMITS.maxBytes) fail('arquivo grande demais (máx. 30 MB)');
        pending = pendingFromCrx(fs.readFileSync(file), { source: 'crx' });
      } else {
        const dir = await this.pick({ properties: ['openDirectory'] });
        if (!dir) return null;
        pending = this.library.pendingFromFolder(dir);
      }
    } catch (err) {
      if (err instanceof ExtensionError) throw err;
      if (err instanceof PackageError || err?.name === 'DownloadError') fail(err.message);
      throw err;
    }
    const installed = this.getConfig().extensions.find((e) => e.id === pending.id);
    if (installed) {
      const was = this.meta(installed.id, installed.version)?.source;
      if (was && (was === 'folder') !== (pending.source === 'folder')) fail('já existe uma extensão instalada com este ID vinda de outra origem');
      // B4 (auditoria rodada 4): veio da loja → a atualização também precisa da prova da loja
      if (was === 'store' && !pending.storeSigned) fail('esta extensão veio da Chrome Web Store: a atualização precisa da assinatura da loja');
      if (compareVersions(pending.version, installed.version) < 0) {
        pending.report.danger.push(`versão mais antiga que a instalada (${installed.version} → ${pending.version})`);
      }
      if (installed.enabledAccounts.length) {
        pending.report.warnings.unshift(`Continua ligada em ${installed.enabledAccounts.length} conta(s); as abertas serão recarregadas com a versão nova.`);
      }
    } else if (this.getConfig().extensions.length >= MAX_EXTENSIONS) {
      fail(`limite de ${MAX_EXTENSIONS} extensões atingido`);
    }
    // B8: no máximo MAX_PENDING análises e MAX_PENDING_BYTES na memória (as mais antigas saem)
    const size = (pd) => [...pd.files.values()].reduce((n, b) => n + b.length, 0);
    let total = size(pending) + [...this.pending.values()].reduce((n, e) => n + size(e.pending), 0);
    while (this.pending.size && (this.pending.size >= MAX_PENDING || total > MAX_PENDING_BYTES)) {
      const [oldest, entry] = this.pending.entries().next().value;
      total -= size(entry.pending);
      this.pending.delete(oldest);
    }
    const token = crypto.randomBytes(16).toString('hex');
    this.pending.set(token, { pending, at: Date.now() });
    return {
      token,
      report: {
        ...pending.report,
        installedVersion: installed?.version ?? null,
        currentBlocked: installed?.blockedHosts ?? null,
      },
    };
  }

  /** Baixa da loja (sessão em memória, sem cookies) e exige a prova da Chrome Web Store. */
  async downloadStore(id) {
    try {
      const ses = session.fromPartition(DOWNLOAD_PARTITION);
      const buf = await downloadCrx(id, { fetchImpl: sessionFetcher(net, ses), chromeVersion: process.versions.chrome });
      return pendingFromCrx(buf, { expectedId: id, requireStore: true, source: 'store' });
    } catch (err) {
      if (err instanceof PackageError || err instanceof DownloadError) fail(err.message);
      throw err;
    }
  }

  async pick(options) {
    const win = this.getWin();
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled || !res.filePaths?.[0] ? null : res.filePaths[0];
  }

  discard({ token }) {
    this.pending.delete(token);
    return true;
  }

  /**
   * Instala o pacote analisado. Extensão nova começa DESLIGADA em todas as contas. Acesso perigoso: confirmação
   * nativa do main (o `confirmDanger` da UI é aceito por compatibilidade e ignorado). `autoUpdate` (só pasta):
   * desligado por padrão; o usuário liga no diálogo (auditoria rodada 8, achado 7).
   */
  async install({ token, blockedHosts, autoUpdate = false }) {
    this.prunePending();
    const entry = this.pending.get(token);
    if (!entry) fail('a análise expirou; analise de novo');
    const { pending } = entry;
    if (pending.report.danger.length) {
      const ok = await this.askDanger({ action: this.getConfig().extensions.some((e) => e.id === pending.id) ? 'update' : 'install', name: pending.report.name, danger: pending.report.danger });
      if (!ok) fail('instalação cancelada: os acessos perigosos não foram confirmados');
      if (this.pending.get(token) !== entry) fail('a análise expirou; analise de novo');
    }
    this.pending.delete(token);
    return this.commit(pending, blockedHosts, { autoUpdate: autoUpdate === true });
  }

  /**
   * Instala um pacote já verificado (cópia atômica) e grava o config. Atualização mantém as contas ligadas e
   * recarrega as abertas. Instalação por pasta guarda a origem; a atualização automática só liga se o usuário
   * pediu (`autoUpdate`); as já instaladas mantêm a escolha que tinham.
   */
  async commit(pending, blockedHosts, { autoUpdate = false } = {}) {
    this.library.install(pending);
    this.metaCache.delete(`${pending.id}@${pending.version}`);
    const existing = this.getConfig().extensions.find((e) => e.id === pending.id);
    this.updateConfig((d) => {
      const item = d.extensions.find((e) => e.id === pending.id);
      if (item) {
        item.version = pending.version;
        item.name = pending.report.name;
        item.blockedHosts = blockedHosts;
        if (item.page && !pending.report.pages.includes(item.page)) item.page = null;
        if (pending.sourcePath) {
          if (!item.sourcePath) item.autoUpdate = autoUpdate === true;
          item.sourcePath = pending.sourcePath;
        }
      } else {
        d.extensions.push({
          id: pending.id,
          name: pending.report.name,
          version: pending.version,
          enabledAccounts: [],
          blockedHosts,
          page: null,
          sourcePath: pending.sourcePath ?? null,
          autoUpdate: Boolean(pending.sourcePath) && autoUpdate === true,
        });
      }
    });
    this.library.prune(pending.id, pending.version);
    this.updates.delete(pending.id);
    this.folderNotes.delete(pending.id);
    this.syncWatchers();
    // atualização de uma extensão já ligada: recarrega onde ela estava
    const reloaded = existing ? await this.reapply(existing.enabledAccounts) : [];
    this.onChange();
    return { id: pending.id, reloaded };
  }

  find(id) {
    const ext = this.getConfig().extensions.find((e) => e.id === id);
    if (!ext) fail('extensão não encontrada');
    return ext;
  }

  /** Liga/desliga numa conta; se a conta está aberta, aplica na hora e recarrega a página dela. */
  async setEnabled({ id, accountId, enabled }) {
    const ext = this.find(id);
    if (!this.getConfig().accounts.some((a) => a.id === accountId)) fail('conta não encontrada');
    const on = ext.enabledAccounts.includes(accountId);
    if (on === enabled) return { reloaded: [] };
    if (enabled && this.enabledFor(accountId).length >= MAX_EXTENSIONS_PER_ACCOUNT) fail(`máximo de ${MAX_EXTENSIONS_PER_ACCOUNT} extensões por conta`);
    // rodada 8 (achado 6): ligar numa conta uma extensão com acesso perigoso pede a confirmação nativa
    const danger = enabled ? (this.meta(ext.id, ext.version)?.report?.danger ?? []) : [];
    if (danger.length) {
      const account = this.getConfig().accounts.find((a) => a.id === accountId);
      const ok = await this.askDanger({ action: 'enable', name: ext.name, danger, account: account?.name ?? '' });
      if (!ok) fail('não ligada: os acessos perigosos não foram confirmados');
      if (this.find(id).enabledAccounts.includes(accountId)) return { reloaded: [] };
    }
    this.updateConfig((d) => {
      const item = d.extensions.find((e) => e.id === id);
      item.enabledAccounts = enabled ? [...item.enabledAccounts, accountId] : item.enabledAccounts.filter((a) => a !== accountId);
    });
    if (!enabled) this.closeWindow(accountId, id);
    const reloaded = await this.reapply([accountId]);
    return { reloaded };
  }

  /** Muda hosts bloqueados, a página e/ou a atualização automática da pasta. O bloqueio vale na hora. */
  update({ id, blockedHosts, page, autoUpdate }) {
    const ext = this.find(id);
    if (autoUpdate !== undefined && !ext.sourcePath) fail('esta extensão não foi instalada de uma pasta');
    if (page !== undefined && page !== null) {
      const pages = this.meta(ext.id, ext.version)?.report?.pages ?? [];
      if (!pages.includes(page)) fail('página não existe nesta extensão');
    }
    this.updateConfig((d) => {
      const item = d.extensions.find((e) => e.id === id);
      if (blockedHosts !== undefined) item.blockedHosts = blockedHosts;
      if (page !== undefined) item.page = page;
      if (autoUpdate !== undefined) item.autoUpdate = autoUpdate;
    });
    if (autoUpdate !== undefined) {
      if (!autoUpdate && this.updates.get(id)?.kind === 'folder') this.updates.delete(id);
      if (!autoUpdate) this.folderNotes.delete(id);
      this.syncWatchers();
      if (autoUpdate) this.checkFolder(id).catch(() => {});
    }
    if (blockedHosts !== undefined) {
      for (const accountId of ext.enabledAccounts) {
        if (this.isRunning(accountId)) this.applyBlocked(accountId, this.sessionFor(accountId));
      }
    }
    this.onChange();
    return true;
  }

  /** Remove de todas as contas e apaga os arquivos. */
  async remove({ id }) {
    const ext = this.find(id);
    for (const key of [...this.windows.keys()]) if (key.endsWith(`:${id}`)) this.closeWindow(...key.split(':'));
    this.updateConfig((d) => {
      d.extensions = d.extensions.filter((e) => e.id !== id);
    });
    for (const acc of this.getConfig().accounts) {
      const ses = this.sessionFor(acc.id);
      if (ses.extensions.getExtension(id)) ses.extensions.removeExtension(id);
      this.loadedHash.delete(`${acc.id}:${id}`);
    }
    const reloaded = await this.reapply(ext.enabledAccounts);
    this.errors.delete(id);
    this.updates.delete(id);
    this.folderNotes.delete(id);
    this.syncWatchers();
    if (!this.library.remove(id)) setTimeout(() => this.library.remove(id), 3_000).unref?.();
    this.onChange();
    return { reloaded };
  }

  // ---------------------------------------------------------------- atualização: pasta de origem

  /** Observa as pastas de origem com atualização automática (fs.watch recursivo + espera de 2 s). */
  syncWatchers() {
    const want = new Map(this.getConfig().extensions.filter((e) => e.autoUpdate && e.sourcePath).map((e) => [e.id, e.sourcePath]));
    for (const [id, w] of [...this.watchers]) {
      if (want.get(id) !== w.path) {
        w.watcher.close();
        this.watchers.delete(id);
      }
    }
    for (const [id, dir] of want) {
      if (this.watchers.has(id)) continue;
      try {
        const watcher = fs.watch(dir, { recursive: true, persistent: false }, () => this.scheduleFolder(id));
        watcher.on('error', () => {
          watcher.close();
          if (this.watchers.get(id)?.watcher === watcher) this.watchers.delete(id);
          this.scheduleFolder(id); // a pasta provavelmente sumiu: a verificação avisa
        });
        this.watchers.set(id, { path: dir, watcher });
      } catch {
        // pasta inexistente: checkFolder mostra o aviso; o tique periódico tenta de novo
      }
    }
  }

  scheduleFolder(id) {
    clearTimeout(this.debounce.get(id));
    const t = setTimeout(() => {
      this.debounce.delete(id);
      this.checkFolder(id).catch(() => {});
    }, FOLDER_DEBOUNCE_MS);
    t.unref?.();
    this.debounce.set(id, t);
  }

  /** Verificações da mesma pasta em fila (nunca duas reinstalações ao mesmo tempo). */
  checkFolder(id) {
    const prev = this.folderQueue.get(id) ?? Promise.resolve();
    const next = prev.then(() => this.runFolderCheck(id)).catch(() => {});
    this.folderQueue.set(id, next);
    return next;
  }

  setFolderNote(id, note) {
    const cur = this.folderNotes.get(id);
    if (note === null ? !cur : cur?.kind === note.kind && cur?.text === note.text) return;
    if (note === null) this.folderNotes.delete(id);
    else this.folderNotes.set(id, note);
    this.onChange();
  }

  /**
   * Pasta mudou? Mesmo hash → nada. Mudança sem acesso novo → reinstala pelo pipeline normal (manifest estrito,
   * limites, cópia atômica), mantém as contas e recarrega as abertas. Acesso novo/perigo → fica pendente.
   */
  async runFolderCheck(id) {
    const ext = this.getConfig().extensions.find((e) => e.id === id);
    if (!ext?.autoUpdate || !ext.sourcePath) return;
    if (!fs.existsSync(ext.sourcePath)) {
      this.setFolderNote(id, { kind: 'missing', at: Date.now(), text: `a pasta ${ext.sourcePath} sumiu; a versão instalada continua` });
      return;
    }
    let pending;
    try {
      pending = this.library.pendingFromFolder(ext.sourcePath);
      if (pending.id !== id) throw new PackageError('a pasta agora gera outro ID de extensão');
    } catch (err) {
      const msg = err instanceof PackageError ? err.message : 'falha ao ler a pasta';
      this.setFolderNote(id, { kind: 'error', at: Date.now(), text: `a mudança na pasta não passou na verificação (${msg}); a versão instalada continua` });
      return;
    }
    const meta = this.meta(ext.id, ext.version);
    const hash = treeHash(pending.files);
    const dec = folderUpdateDecision({
      oldReport: meta?.report,
      newReport: pending.report,
      oldHash: meta?.treeHash,
      newHash: hash,
      oldVersion: ext.version,
      newVersion: pending.version,
    });
    if (dec.action === 'same') {
      if (this.updates.get(id)?.kind === 'folder') {
        this.updates.delete(id);
        this.onChange();
      }
      if (this.folderNotes.get(id)?.kind !== 'updated') this.setFolderNote(id, null);
      return;
    }
    if (dec.action === 'review') {
      this.updates.set(id, { kind: 'folder', version: pending.version, diff: dec.diff, hash, danger: pending.report.danger });
      this.onChange();
      return;
    }
    try {
      const res = await this.commit(pending, ext.blockedHosts);
      this.setFolderNote(id, { kind: 'updated', at: Date.now(), text: ext.sourcePath, reloaded: res.reloaded });
    } catch (err) {
      this.setFolderNote(id, { kind: 'error', at: Date.now(), text: `não deu para reinstalar (${String(err?.message ?? err).slice(0, 160)}); a versão instalada continua` });
    }
  }

  // ---------------------------------------------------------------- atualização: loja

  storeExtensions() {
    return this.getConfig().extensions.filter((e) => this.meta(e.id, e.version)?.source === 'store');
  }

  /**
   * Pergunta à loja se há versão nova (1×/dia; `force` = "Verificar agora"). Nada de rede sem extensão da loja
   * ou durante a pausa. Versão nova é baixada e analisada ANTES de aparecer; nunca instala sozinha.
   */
  checkStore({ force = false } = {}) {
    if (this.storeCheck.running) return this.storeCheck.running;
    const list = this.storeExtensions();
    const cfg = this.getConfig().extensionUpdates ?? {};
    const paused = this.isPaused();
    if (force ? !list.length || paused : !shouldCheckStore({ enabled: cfg.check !== false, hasStore: list.length > 0, paused, now: Date.now(), lastCheck: cfg.lastCheck })) {
      return Promise.resolve({ checked: 0 });
    }
    const run = this.runStoreCheck(list).finally(() => {
      this.storeCheck.running = null;
      this.onChange();
    });
    this.storeCheck.running = run;
    this.onChange();
    return run;
  }

  async runStoreCheck(list) {
    this.updateConfig((d) => {
      d.extensionUpdates = { ...d.extensionUpdates, lastCheck: Date.now() }; // falha também conta: sem insistir
    });
    let found;
    try {
      const ses = session.fromPartition(DOWNLOAD_PARTITION);
      found = await checkStoreUpdates(list.map((e) => ({ id: e.id, version: e.version })), {
        fetchImpl: sessionFetcher(net, ses),
        chromeVersion: process.versions.chrome,
      });
      this.storeCheck.error = null;
    } catch (err) {
      this.storeCheck.error = String(err?.message ?? err).slice(0, 200);
      return { checked: list.length, error: this.storeCheck.error };
    }
    // anúncios antigos que já não valem (instalada ficou igual/mais nova)
    for (const [id, up] of [...this.updates]) {
      const ext = list.find((e) => e.id === id);
      if (up.kind === 'store' && (!ext || compareVersions(up.version, ext.version) <= 0)) this.updates.delete(id);
    }
    for (const { id, version } of newerVersions(list, found)) {
      if (this.isPaused()) break;
      if (this.updates.get(id)?.version === version && !this.updates.get(id)?.error) continue;
      const ext = list.find((e) => e.id === id);
      try {
        const pending = await this.downloadStore(id);
        if (compareVersions(pending.version, ext.version) <= 0) continue;
        const diff = permissionDiff(this.meta(ext.id, ext.version)?.report ?? {}, pending.report);
        this.updates.set(id, { kind: 'store', version: pending.version, diff, danger: pending.report.danger });
      } catch (err) {
        this.updates.set(id, { kind: 'store', version, error: String(err?.message ?? err).slice(0, 200) });
      }
    }
    return { checked: list.length, found: [...this.updates.values()].filter((u) => u.kind === 'store').length };
  }

  /** "Verificar agora": loja (mesmo fora da hora) e pastas de origem. */
  async checkUpdates() {
    if (this.isPaused() && this.storeExtensions().length) fail('IdleStack pausado: clique em Retomar para verificar a loja');
    for (const ext of this.getConfig().extensions) if (ext.autoUpdate) await this.checkFolder(ext.id);
    const res = await this.checkStore({ force: true });
    return { ...res, pending: this.updates.size };
  }

  /**
   * Aplica a atualização pendente (1 clique). Lê/baixa de novo e confere que é exatamente o que foi mostrado;
   * loja exige a prova da Chrome Web Store (B4); perigo exige a confirmação nativa do main (rodada 8).
   */
  async applyUpdate({ id }) {
    const ext = this.find(id);
    const up = this.updates.get(id);
    if (!up) fail('não há atualização pendente para esta extensão');
    let pending;
    if (up.kind === 'folder') {
      if (!ext.sourcePath || !fs.existsSync(ext.sourcePath)) fail('a pasta de origem sumiu');
      try {
        pending = this.library.pendingFromFolder(ext.sourcePath);
      } catch (err) {
        if (err instanceof PackageError) fail(err.message);
        throw err;
      }
      if (pending.id !== id) fail('a pasta agora gera outro ID de extensão');
      if (treeHash(pending.files) !== up.hash) {
        this.updates.delete(id);
        this.checkFolder(id).catch(() => {});
        fail('a pasta mudou de novo; revise a nova mudança');
      }
    } else {
      if (this.isPaused()) fail('IdleStack pausado: clique em Retomar');
      pending = await this.downloadStore(id);
      if (pending.version !== up.version) {
        this.updates.delete(id);
        fail('a loja mudou a versão desde a verificação; verifique de novo');
      }
      const diff = permissionDiff(this.meta(ext.id, ext.version)?.report ?? {}, pending.report);
      if (JSON.stringify(diff) !== JSON.stringify(up.diff ?? null)) {
        this.updates.set(id, { kind: 'store', version: pending.version, diff, danger: pending.report.danger });
        fail('os acessos pedidos mudaram desde a verificação; revise de novo');
      }
    }
    const danger = pending.report.danger.length > 0 || (up.diff?.danger ?? []).length > 0;
    if (danger) {
      const ok = await this.askDanger({ action: 'update', name: ext.name, danger: [...new Set([...(up.diff?.danger ?? []), ...pending.report.danger])] });
      if (!ok) fail('atualização cancelada: os acessos perigosos não foram confirmados');
      if (this.updates.get(id) !== up) fail('a atualização mudou enquanto a confirmação estava aberta; revise de novo');
    }
    const res = await this.commit(pending, ext.blockedHosts);
    if (up.kind === 'folder') this.setFolderNote(id, { kind: 'updated', at: Date.now(), text: ext.sourcePath, reloaded: res.reloaded });
    return res;
  }

  /** Para de observar as pastas (app saindo). */
  stopWatching() {
    for (const t of this.debounce.values()) clearTimeout(t);
    this.debounce.clear();
    for (const w of this.watchers.values()) w.watcher.close();
    this.watchers.clear();
  }

  // ---------------------------------------------------------------- janela da página da extensão

  closeWindow(accountId, extId) {
    const key = `${accountId}:${extId}`;
    const w = this.windows.get(key);
    this.windows.delete(key);
    if (w && !w.isDestroyed()) w.close();
  }

  /** Abre a página da extensão (popup/opções/página única) numa janela filha, na partição da conta. */
  async open({ id, accountId }) {
    const ext = this.find(id);
    const acc = this.getConfig().accounts.find((a) => a.id === accountId);
    if (!acc) fail('conta não encontrada');
    if (!ext.enabledAccounts.includes(accountId)) fail('a extensão está desligada nesta conta');
    const page = this.pageOf(ext);
    if (!page) fail('esta extensão não tem página para abrir; escolha uma no diálogo Extensões');
    await this.prepare(accountId);
    const ses = this.sessionFor(accountId);
    if (!ses.extensions.getExtension(id)) fail(this.errors.get(id) ?? 'a extensão não está carregada nesta conta');
    const key = `${accountId}:${id}`;
    const existing = this.windows.get(key);
    if (existing && !existing.isDestroyed()) {
      revealWindow(existing, { focus: true }); // modo de teste e2e: sem roubar o foco
      return true;
    }
    const report = this.meta(ext.id, ext.version)?.report;
    const popup = report?.pageReason === 'popup' && page === report.page;
    const parent = this.getWin();
    const w = new BrowserWindow({
      parent: parent ?? undefined,
      width: popup ? 420 : 1000,
      height: popup ? 600 : 720,
      minWidth: 320,
      minHeight: 240,
      title: `${ext.name} — ${acc.name}`,
      autoHideMenuBar: true,
      backgroundColor: '#0f1115',
      ...quietWindowOptions(), // modo de teste e2e: fora da tela, aparece sem ativar
      webPreferences: webPrefsForExtensionPage(accountId),
    });
    if (quietWindowOptions().show === false) revealWindow(w);
    w.setMenu(null);
    hardenExtensionPageContents(w.webContents, id, acc.url);
    // o título é da página da extensão; mantemos o nome da conta visível
    w.on('page-title-updated', (e) => e.preventDefault());
    this.windows.set(key, w);
    w.on('closed', () => {
      if (this.windows.get(key) === w) this.windows.delete(key);
    });
    await w.loadURL(`chrome-extension://${id}/${page}`).catch(() => {});
    return true;
  }

  /** Há extensão carregada na sessão da conta? (ex.: desligada enquanto a conta estava parada) */
  hasLoaded(accountId) {
    try {
      return this.sessionFor(accountId).extensions.getAllExtensions().length > 0;
    } catch {
      return false;
    }
  }

  closeAccount(accountId) {
    for (const key of [...this.windows.keys()]) if (key.startsWith(`${accountId}:`)) this.closeWindow(...key.split(':'));
  }

  closeAll() {
    for (const key of [...this.windows.keys()]) this.closeWindow(...key.split(':'));
  }
}
