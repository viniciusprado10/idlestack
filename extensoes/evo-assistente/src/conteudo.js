// Evo Assistente: content script isolado. Recebe do MAIN world (pagina.js) os eventos saneados pelo canal
// autenticado, aprende as caçadas da janela do jogo, guarda o estado no chrome.storage.local (da partição da
// conta, no IdleStack) e desenha o painel. Ações no jogo só a partir de um clique REAL do usuário (isTrusted).
(function () {
  'use strict';

  const L = globalThis.EvoLogica;
  if (!L?.estado || !L?.painel || window.top !== window) return;

  const CHAVE = 'evo';
  const CHAVE_WIKI = 'evoWiki';
  const DIA = 864e5;
  let wiki = L.wiki.cacheVazio();
  let buscandoWiki = false;
  const EVENTOS = new Set(['login_ok', 'zone_changed', 'party_rebuilt', 'box_update', 'evolved', 'wild_respawned', 'market_results', 'travel_denied']);

  let estado = L.estado.novoEstado();
  let porta = null;
  let nonce = null;
  let painel = null;
  let ocupado = false;
  let statusSocket = 'aguardando o jogo';
  let carregado = false;
  const pendentes = []; // eventos que chegaram antes de ler o armazenamento

  // 1) Canal com o MAIN world: aceita UMA porta, com nonce de 32 hex, e não deixa o evento chegar à página.
  window.addEventListener(
    'message',
    (ev) => {
      if (ev.source !== window || ev.data === null || typeof ev.data !== 'object' || ev.data.__evoAssistente !== 'porta') return;
      ev.stopImmediatePropagation();
      if (porta) return;
      const n = ev.data.nonce;
      if (typeof n !== 'string' || !/^[0-9a-f]{32}$/.test(n) || ev.ports.length !== 1) return;
      porta = ev.ports[0];
      nonce = n;
      porta.onmessage = receber;
    },
    true,
  );

  function enviar(msg) {
    if (porta) porta.postMessage({ nonce, ...msg });
  }

  function receber(ev) {
    const m = ev.data;
    if (m === null || typeof m !== 'object' || m.nonce !== nonce) return;
    if (m.tipo === 'evento' && EVENTOS.has(m.nome) && m.dados && typeof m.dados === 'object') {
      if (!carregado) return void pendentes.push(m);
      aplicar(m);
    } else if (m.tipo === 'resposta' && typeof m.texto === 'string') {
      if (m.estado !== 'progresso') ocupado = false;
      anotar(`${m.estado === 'erro' ? 'Falhou: ' : ''}${m.texto}`);
    } else if (m.tipo === 'socket') {
      statusSocket = m.estado === 'observando' ? 'conectado ao jogo' : 'socket do jogo não encontrado';
      desenhar();
    }
  }

  function aplicar(m) {
    if (m.nome === 'travel_denied') return; // a resposta da ação já registra
    estado = L.estado.aplicarEvento(estado, m.nome, m.dados);
    if (m.nome === 'login_ok' || m.nome === 'box_update' || m.nome === 'evolved' || m.nome === 'party_rebuilt') {
      aplicarWiki();
      atualizarWiki();
    }
    if (m.nome === 'market_results') anotar(`mercado: ${estado.mercado.length} oferta(s) avaliadas da sua busca`);
    else {
      salvar();
      desenhar();
    }
  }

  // 2) Armazenamento (por partição no IdleStack; por perfil no Chrome)
  let timerSalvar = null;
  function salvar() {
    if (timerSalvar) return; // já agendado: grava o estado mais novo quando disparar (sem adiar para sempre)
    timerSalvar = setTimeout(() => {
      timerSalvar = null;
      try {
        chrome.storage.local.set({ [CHAVE]: L.estado.paraGuardar(estado) });
      } catch {
        /* extensão recarregada: ignora */
      }
    }, 400);
  }

  function anotar(texto) {
    estado = L.estado.registrar(estado, texto);
    salvar();
    desenhar();
  }

  chrome.storage.local.get([CHAVE, CHAVE_WIKI], (r) => {
    estado = L.estado.restaurar(estado, r?.[CHAVE]);
    wiki = L.wiki.restaurarCache(r?.[CHAVE_WIKI]);
    aplicarWiki();
    carregado = true;
    for (const m of pendentes.splice(0)) aplicar(m);
    desenhar();
    atualizarWiki();
  });

  // 3) Wiki pública do jogo: atributo e estágio de todas as espécies (1 página, no máximo 1×/dia) e o elemento
  //    das espécies que você tem (1 página por espécie, uma a cada 3 s). Só cache local; nada é enviado.

  function aplicarWiki() {
    let atributos = estado.atributos;
    const elementos = {};
    for (const [nome, e] of Object.entries(wiki.especies)) {
      if (e.atributo) atributos = L.estado.aprenderAtributo(atributos, nome, e.atributo);
      if (e.elemento) elementos[nome] = e.elemento;
    }
    estado = { ...estado, atributos, elementos, zonasWiki: L.wiki.zonasDaWiki(wiki) };
  }

  function guardarWiki() {
    try {
      chrome.storage.local.set({ [CHAVE_WIKI]: wiki });
    } catch {
      /* extensão recarregada */
    }
  }

  let deNovo = false;
  async function atualizarWiki() {
    if (!globalThis.EvoRede) return;
    if (buscandoWiki) {
      deNovo = true; // termina a rodada atual e roda outra (ex.: escolheu outro Digimon no meio)
      return;
    }
    buscandoWiki = true;
    try {
      if (Date.now() - wiki.listaEm > DIA) {
        const lista = L.wiki.lerLista(await EvoRede.baixarWiki('/wiki/digimon'));
        if (lista.length) {
          wiki = L.wiki.juntarLista(wiki, lista);
          guardarWiki();
          aplicarWiki();
          salvar();
          desenhar();
          anotar(`wiki do jogo: atributos de ${lista.length} espécies atualizados`);
        }
      }
      if (Date.now() - wiki.sistemaEm > DIA) {
        // regras que geram as caçadas e as áreas (faixas por estágio e por modo); falha aqui não impede o resto
        try {
          const sis = L.wiki.lerCacadas(await EvoRede.baixarWiki('/wiki/sistemas/cacadas'));
          if (sis) {
            wiki = L.wiki.juntarCacadas(wiki, sis);
            guardarWiki();
            aplicarWiki();
            desenhar();
            anotar(`wiki do jogo: regras das caçadas e ${sis.areas.length} áreas atualizadas`);
          }
        } catch (e) {
          anotar(`wiki do jogo: página de caçadas indisponível (${String(e?.message ?? e).slice(0, 60)})`);
        }
      }
      // fichas (elemento e caçada): primeiro as suas espécies, depois as caçadas que cabem no Digimon escolhido
      const minhas = L.estado.listaDigimons(estado).map((d) => d.especie);
      const nivel = L.estado.digimonEscolhido(estado)?.nivel;
      const pedir = [...new Set([...minhas, ...L.wiki.candidatas(wiki, nivel)])];
      for (const nome of L.wiki.faltamDetalhes(wiki, pedir).slice(0, 60)) {
        await new Promise((ok) => setTimeout(ok, 3000));
        let det = null;
        try {
          det = L.wiki.lerDetalhe(await EvoRede.baixarWiki(`/wiki/digimon/${wiki.especies[nome].slug}`));
        } catch {
          /* página ausente: tenta de novo mais tarde */
        }
        wiki = L.wiki.juntarDetalhe(wiki, nome, det);
        guardarWiki();
        aplicarWiki();
        desenhar();
      }
    } catch (e) {
      anotar(`wiki do jogo indisponível agora (${String(e?.message ?? e).slice(0, 60)})`);
    } finally {
      buscandoWiki = false;
      if (deNovo) {
        deNovo = false;
        setTimeout(atualizarWiki, 3000);
      }
    }
  }

  chrome.storage.onChanged?.addListener((mudou, area) => {
    // "Apagar dados" na página da extensão: volta ao estado limpo (mantém o que veio do socket nesta sessão)
    if (area === 'local' && CHAVE in mudou && mudou[CHAVE].newValue === undefined) {
      const atual = estado;
      estado = { ...L.estado.novoEstado(), party: atual.party, ativo: atual.ativo, storage: atual.storage, zonaAtual: atual.zonaAtual, mercado: atual.mercado };
      aplicarWiki();
      desenhar();
    }
  });

  // 3) Ações do painel
  function aoAcao(acao, dados, ev) {
    switch (acao) {
      case 'recolher':
        estado = { ...estado, recolhido: !estado.recolhido };
        break;
      case 'aba':
        if (L.estado.ABAS.includes(dados.aba)) estado = { ...estado, aba: dados.aba };
        break;
      case 'escolher':
        estado = { ...estado, escolhido: { chave: dados.chave, especie: dados.especie }, aba: 'cacadas' };
        estado = L.estado.registrar(estado, `você escolheu ${dados.especie} para upar`);
        setTimeout(atualizarWiki, 0); // lê sob demanda as fichas das caçadas que cabem nele
        break;
      case 'atributo':
        estado = { ...estado, atributos: L.estado.aprenderAtributo(estado.atributos, dados.especie, dados.attr) };
        estado = L.estado.registrar(estado, `você marcou ${dados.especie} como ${dados.attr}`);
        break;
      case 'ir':
        irEFarmar(dados.zona, ev);
        return;
      default:
        return;
    }
    salvar();
    desenhar();
  }

  function irEFarmar(zonaId, ev) {
    if (!ev || ev.isTrusted !== true) {
      anotar('clique ignorado: não veio do usuário');
      return;
    }
    if (ocupado) return;
    const z = estado.zonas[zonaId]; // só ids que o próprio jogo mostrou (o id já traz o modo do mapa)
    if (!z) return;
    if (!porta) {
      anotar('Falhou: sem canal com a página (recarregue o jogo)');
      return;
    }
    ocupado = true;
    anotar(`você pediu: ir para ${z.nome} e ligar o Auto-Farm do jogo`);
    enviar({ tipo: 'ir-e-farmar', zonaId });
    setTimeout(() => {
      if (ocupado) {
        ocupado = false;
        desenhar();
      }
    }, 25_000);
  }

  // 4) Janela Caçadas do jogo: aprende id (que já traz o modo), nome e faixa de cada linha que o jogo desenhou.
  //    A janela mostra 8 linhas por página: cada página que você abrir (e cada modo/aba) é lida e guardada.
  function textoDireto(no) {
    return Array.from(no?.childNodes ?? [])
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent)
      .join(' ')
      .trim();
  }

  function lerJanelaCacadas() {
    let zonas = estado.zonas;
    for (const art of document.querySelectorAll('article.hnt-hunt:not(.is-ico)')) {
      const ir = art.querySelector('[data-act="go"][data-zone]');
      // linha sem "IR" e não travada = a zona onde você está (o jogo tira o botão dela)
      const id = ir?.getAttribute('data-zone') ?? (!art.classList.contains('is-locked') && art.querySelector('.hnt-btn[disabled]') ? estado.zonaAtual : null);
      const z = L.estado.lerLinhaCacada({
        zonaId: id,
        titulo: textoDireto(art.querySelector('h3')),
        onde: art.querySelector('.hnt-where')?.textContent ?? '',
      });
      if (z) zonas = L.estado.aprenderZona(zonas, z);
    }
    if (zonas !== estado.zonas) {
      const antes = Object.keys(estado.zonas).length;
      estado = { ...estado, zonas };
      const novas = Object.keys(zonas).length - antes;
      if (novas > 0) estado = L.estado.registrar(estado, `aprendeu ${novas} caçada(s) da janela Caçadas`);
      salvar();
      desenhar();
    }
  }

  let timerJanela = null;
  const observador = new MutationObserver(() => {
    if (timerJanela) return;
    timerJanela = setTimeout(() => {
      timerJanela = null;
      lerJanelaCacadas();
    }, 500);
  });

  // 5) Painel
  function desenhar() {
    if (!painel || !carregado) return;
    painel.atualizar(estado, { status: statusSocket, ocupado });
  }

  function montar() {
    painel = L.painel.criar({
      aoAcao,
      aoMover: (p) => {
        estado = { ...estado, posicao: p };
        salvar();
      },
      aoMudarCriterios: (c) => {
        estado = { ...estado, criterios: L.mercado.validarCriterios(c) };
        salvar();
        desenhar();
      },
    });
    document.documentElement.append(painel.host);
    observador.observe(document.documentElement, { childList: true, subtree: true });
    lerJanelaCacadas();
    desenhar();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', montar, { once: true });
  else montar();
})();
