// Evo Assistente: painel na página (Shadow DOM, arrastável, recolhível). Só createElement + textContent:
// nenhum dado do jogo vira HTML. Os cliques chegam ao conteudo.js com o próprio evento (para conferir isTrusted).
(function (raiz) {
  'use strict';

  const CSS = `
:host { all: initial; }
.caixa { font: 12px/1.35 system-ui, "Segoe UI", sans-serif; color: #e8eef7; background: rgba(14, 20, 32, .96);
  border: 1px solid #3b4d6b; border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.5); width: 360px; max-height: 70vh;
  display: flex; flex-direction: column; overflow: hidden; }
.topo { display: flex; align-items: center; gap: 6px; padding: 6px 8px; background: #1d2a40; cursor: move; user-select: none; }
.titulo { font-weight: 700; flex: 1; }
.status { font-size: 11px; color: #9fb3d1; }
button { font: inherit; color: inherit; background: #2a3b58; border: 1px solid #45608c; border-radius: 4px; padding: 2px 8px; cursor: pointer; }
button:hover:not([disabled]) { background: #36507a; }
button[disabled] { opacity: .45; cursor: not-allowed; }
.recolhido .corpo { display: none; }
.recolhido.caixa { width: auto; }
.abas { display: flex; gap: 4px; padding: 6px 8px 0; }
.abas button[aria-pressed="true"] { background: #4a6fa8; border-color: #7da2dc; }
.conteudo { padding: 6px 8px; overflow: auto; flex: 1; }
.aviso { margin: 0; padding: 6px 8px; font-size: 11px; color: #ffd48a; border-top: 1px solid #2d3b55; }
.linha { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; padding: 4px; border-bottom: 1px solid #26344b; }
.linha.escolhida { background: #233a5e; }
.linha.boa { background: #1f4a33; }
.sub { color: #a9b8cf; font-size: 11px; grid-column: 1 / 2; }
.tag { display: inline-block; padding: 0 5px; border-radius: 3px; background: #33476a; margin-left: 4px; font-size: 11px; }
.nota-S, .nota-SS, .nota-SSS { background: #8a5a12; }
.nota-A { background: #2f6a3e; }
.risco-alto { color: #ff8f8f; }
.vazio { color: #a9b8cf; padding: 6px 0; }
.attrs { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; padding: 3px 0; }
label { display: flex; gap: 6px; align-items: center; margin: 3px 0; }
input, select { font: inherit; color: #e8eef7; background: #101827; border: 1px solid #45608c; border-radius: 4px; padding: 1px 4px; }
input[type=number] { width: 90px; }
h4 { margin: 8px 0 4px; font-size: 12px; }
`;

  function el(tag, props = {}, ...filhos) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'texto') n.textContent = String(v);
      else if (k === 'classe') n.className = v;
      else if (k === 'dados') {
        for (const [dk, dv] of Object.entries(v)) if (dv !== undefined && dv !== null) n.dataset[dk] = String(dv);
      } else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const f of filhos.flat()) if (f !== null && f !== undefined && f !== false) n.append(typeof f === 'string' ? document.createTextNode(f) : f);
    return n;
  }

  const hora = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour12: false });
  const NOMES_ABAS = { digimons: 'Digimons', cacadas: 'Caçadas', mercado: 'Mercado', registro: 'Registro' };

  /**
   * @param {object} cb { aoAcao(acao, dados, evento), aoMover({x,y}), aoMudarCriterios(c) }
   */
  function criar(cb) {
    const host = document.createElement('evo-assistente');
    host.setAttribute('data-evo-assistente', '');
    Object.assign(host.style, { position: 'fixed', left: '12px', top: '12px', zIndex: '2147483000' });
    const raizSombra = host.attachShadow({ mode: 'open' });
    try {
      const folha = new CSSStyleSheet();
      folha.replaceSync(CSS);
      raizSombra.adoptedStyleSheets = [folha];
    } catch {
      raizSombra.append(el('style', { texto: CSS }));
    }

    const status = el('span', { classe: 'status', texto: 'aguardando o jogo' });
    const botaoRecolher = el('button', { type: 'button', title: 'Recolher/abrir', dados: { acao: 'recolher' }, texto: '–' });
    const topo = el('div', { classe: 'topo' }, el('span', { classe: 'titulo', texto: 'Evo Assistente' }), status, botaoRecolher);
    const abas = el('nav', { classe: 'abas' });
    const conteudo = el('section', { classe: 'conteudo' });
    const aviso = el('p', {
      classe: 'aviso',
      texto: 'Nada acontece sem o seu clique. Automação pode violar os termos do jogo: use por sua conta e risco.',
    });
    const caixa = el('div', { classe: 'caixa' }, topo, el('div', { classe: 'corpo' }, abas, conteudo, aviso));
    raizSombra.append(caixa);

    raizSombra.addEventListener('click', (ev) => {
      const alvo = ev.target instanceof Element ? ev.target.closest('[data-acao]') : null;
      if (!alvo || alvo.disabled) return;
      cb.aoAcao(alvo.dataset.acao, { ...alvo.dataset }, ev);
    });
    raizSombra.addEventListener('change', (ev) => {
      if (ev.target instanceof Element && ev.target.closest('[data-criterios]')) cb.aoMudarCriterios(lerCriterios());
    });

    // Arrastar pelo topo
    let arrasto = null;
    topo.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || (ev.target instanceof Element && ev.target.closest('button'))) return;
      const r = host.getBoundingClientRect();
      arrasto = { dx: ev.clientX - r.left, dy: ev.clientY - r.top };
      topo.setPointerCapture(ev.pointerId);
    });
    topo.addEventListener('pointermove', (ev) => {
      if (!arrasto) return;
      posicionar({ x: ev.clientX - arrasto.dx, y: ev.clientY - arrasto.dy });
    });
    topo.addEventListener('pointerup', () => {
      if (!arrasto) return;
      arrasto = null;
      const r = host.getBoundingClientRect();
      cb.aoMover({ x: Math.round(r.left), y: Math.round(r.top) });
    });

    function posicionar(p) {
      const w = host.offsetWidth || 360;
      const x = Math.min(Math.max(0, p.x), Math.max(0, innerWidth - Math.min(w, 120)));
      const y = Math.min(Math.max(0, p.y), Math.max(0, innerHeight - 32));
      host.style.left = `${Math.round(x)}px`;
      host.style.top = `${Math.round(y)}px`;
    }

    let formCriterios = null;
    let ultimaAssinatura = '';
    function lerCriterios() {
      if (!formCriterios) return {};
      const f = formCriterios;
      return {
        notaMinima: f.querySelector('[name=nota]').value,
        precoMaximo: Number(f.querySelector('[name=preco]').value) || 0,
        moeda: f.querySelector('[name=moeda]').value,
        soPrismatic: f.querySelector('[name=prism]').checked,
      };
    }

    function linhaDigimon(d, escolhido) {
      const L = raiz.EvoLogica;
      const n = L.regras.nota(d);
      const p = L.regras.power(d);
      return el(
        'div',
        { classe: `linha${escolhido ? ' escolhida' : ''}`, dados: { chave: d.chave } },
        el(
          'div',
          {},
          el('strong', { texto: `${d.ativo ? '★ ' : ''}${d.prismatic ? '✨ ' : ''}${d.especie}` }),
          ` Lv ${d.nivel ?? '?'}`,
          el('span', { classe: 'tag', texto: d.atributo ?? 'atributo ?' }),
          d.elemento ? el('span', { classe: 'tag', texto: d.elemento }) : null,
          n ? el('span', { classe: `tag nota-${n.letra}`, texto: `Nota ${n.letra}` }) : null,
        ),
        el('button', { type: 'button', dados: { acao: 'escolher', chave: d.chave, especie: d.especie }, texto: escolhido ? 'Escolhido' : 'Upar este' }),
        el('div', { classe: 'sub', texto: `${d.local === 'party' ? 'Party' : 'Storage'} · ${d.raridade ?? 'raridade ?'} · Power ${p ?? '—'}${n ? ` · bônus ${String(n.total).replace('.', ',')}%` : ''}` }),
      );
    }

    function abaDigimons(e) {
      const L = raiz.EvoLogica;
      const lista = L.estado.listaDigimons(e);
      if (!lista.length) return [el('p', { classe: 'vazio', texto: 'Entre no jogo: a lista aparece quando o servidor manda os seus Digimons.' })];
      const esc = L.estado.digimonEscolhido(e);
      return lista.map((d) => linhaDigimon(d, esc?.chave === d.chave));
    }

    function abaCacadas(e, extra) {
      const L = raiz.EvoLogica;
      const d = L.estado.digimonEscolhido(e);
      const out = [];
      if (!d) out.push(el('p', { classe: 'vazio', texto: 'Escolha um Digimon na aba Digimons ("Upar este").' }));
      else {
        const R = L.regras;
        const maximo = Number.isInteger(d.nivel) && d.nivel >= R.NIVEL_MAX;
        const falta = Number.isInteger(d.nivel) && !maximo ? Math.max(0, (d.xpProx ?? R.xpParaSubir(d.nivel)) - (d.xp ?? 0)) : null;
        out.push(
          el(
            'h4',
            {},
            `Upando: ${d.especie} Lv ${d.nivel ?? '?'} (${d.atributo ?? 'atributo ?'})`,
            d.elemento ? ` · ${d.elemento}` : '',
            falta !== null ? el('span', { classe: 'sub', texto: ` · faltam ${falta.toLocaleString('pt-BR')} XP para o Lv ${d.nivel + 1}` }) : null,
          ),
        );
        const rotas = maximo ? [] : L.rota.rankear(d, L.estado.catalogo(e), e.atributos, L.estado.nivelMinimoParty(e), { elementos: e.elementos });
        if (maximo) out.push(el('p', { classe: 'vazio', texto: `Lv ${R.NIVEL_MAX} é o nível máximo: o XP não acumula mais, então não há caçada para recomendar.` }));
        else if (!rotas.length) {
          out.push(el('p', { classe: 'vazio', texto: 'Nenhuma caçada conhecida ainda: aguarde a leitura da wiki do jogo ou abra a janela Caçadas.' }));
        }
        rotas.slice(0, 10).forEach((r, i) => {
          const modo = R.MODOS[r.modo]?.nome ?? 'Normal';
          out.push(
            el(
              'div',
              { classe: 'linha', dados: { zona: r.id ?? undefined, chave: r.chave, posicao: i + 1 } },
              el(
                'div',
                {},
                el('strong', { texto: `${i + 1}. ${r.nome}` }),
                el('span', { classe: 'tag', texto: modo }),
                r.id && r.id === e.zonaAtual ? el('span', { classe: 'tag', texto: 'você está aqui' }) : null,
              ),
              el('button', {
                type: 'button',
                dados: r.id ? { acao: 'ir', zona: r.id } : { chave: r.chave },
                disabled: !r.id || r.bloqueada || extra.ocupado,
                title: r.id
                  ? `Viaja para este mapa no modo ${modo} (change_zone do próprio jogo) e liga o Auto-Farm oficial (tecla F)`
                  : `A wiki não publica o id do mapa: abra esta caçada uma vez na janela Caçadas do jogo (modo ${modo}) para liberar o botão`,
                texto: 'Ir e farmar',
              }),
              el('div', { classe: `sub${r.risco === 'alto' ? ' risco-alto' : ''}`, texto: r.id ? r.motivo : `${r.motivo} · só recomendação (id do mapa ainda não visto)` }),
            ),
          );
        });
      }
      const sem = L.estado.especiesSemAtributo(e);
      if (sem.length) {
        out.push(el('h4', { texto: 'Atributos que a wiki do jogo não informou (marque aqui)' }));
        for (const esp of sem.slice(0, 30)) {
          out.push(
            el(
              'div',
              { classe: 'attrs', dados: { especie: esp } },
              el('span', { texto: esp }),
              ...L.estado.ATRIBUTOS.map((a) => el('button', { type: 'button', dados: { acao: 'atributo', especie: esp, attr: a }, texto: a })),
            ),
          );
        }
      }
      return out;
    }

    function abaMercado(e) {
      const L = raiz.EvoLogica;
      const c = L.mercado.validarCriterios(e.criterios);
      const opcao = (v, rotulo, atual) => el('option', { value: v, selected: v === atual, texto: rotulo });
      formCriterios = el(
        'div',
        { dados: { criterios: '1' } },
        el('label', {}, 'Nota mínima', el('select', { name: 'nota' }, L.regras.ORDEM_NOTAS.map((n) => opcao(n, n, c.notaMinima)))),
        el('label', {}, 'Preço máximo (0 = sem limite)', el('input', { name: 'preco', type: 'number', min: '0', step: '1', value: String(c.precoMaximo) })),
        el('label', {}, 'Moeda', el('select', { name: 'moeda' }, opcao('bits', 'Bits', c.moeda), opcao('cash', 'EIW-COIN', c.moeda), opcao('qualquer', 'Qualquer', c.moeda))),
        el('label', {}, el('input', { name: 'prism', type: 'checkbox', checked: c.soPrismatic }), 'Só Prismatic'),
      );
      const out = [formCriterios];
      const avaliados = L.mercado.avaliar(e.mercado, c);
      if (!avaliados.length) out.push(el('p', { classe: 'vazio', texto: 'Faça uma busca no Mercado do jogo: as ofertas aparecem aqui com Nota e Power. Nada é comprado.' }));
      for (const a of avaliados) {
        out.push(
          el(
            'div',
            { classe: `linha${a.boa ? ' boa' : ''}`, dados: { anuncio: a.id ?? '' } },
            el(
              'div',
              {},
              el('strong', { texto: `${a.prismatic ? '✨ ' : ''}${a.especie ?? a.item ?? a.tipo ?? '?'}` }),
              a.nivel ? ` Lv ${a.nivel}` : '',
              a.nota ? el('span', { classe: `tag nota-${a.nota.letra}`, texto: `Nota ${a.nota.letra}` }) : null,
              a.boa ? el('span', { classe: 'tag', texto: 'Boa oferta' }) : null,
            ),
            el('span', { texto: `${a.preco ?? '?'} ${a.moeda === 'cash' ? 'EIW-COIN' : 'Bits'}` }),
            el('div', { classe: 'sub', texto: `${a.raridade ?? ''} · Power ${a.power ?? '—'}${a.motivos.length ? ` · ${a.motivos.join(', ')}` : ''}` }),
          ),
        );
      }
      return out;
    }

    function abaRegistro(e) {
      if (!e.log.length) return [el('p', { classe: 'vazio', texto: 'Nada registrado ainda.' })];
      return [...e.log].reverse().map((x) => el('div', { classe: 'linha registro' }, el('div', {}, el('span', { classe: 'tag', texto: hora(x.quando) }), ` ${x.texto}`)));
    }

    function atualizar(e, extra = {}) {
      caixa.classList.toggle('recolhido', e.recolhido);
      botaoRecolher.textContent = e.recolhido ? '+' : '–';
      status.textContent = extra.status ?? '';
      if (e.posicao) posicionar(e.posicao);
      abas.replaceChildren(
        ...Object.entries(NOMES_ABAS).map(([k, v]) => el('button', { type: 'button', 'aria-pressed': String(e.aba === k), dados: { acao: 'aba', aba: k }, texto: v })),
      );
      if (e.recolhido) {
        ultimaAssinatura = '';
        return;
      }
      // só reconstrói o conteúdo quando o que a aba mostra mudou (não atrapalha quem está digitando)
      const base = { aba: e.aba, escolhido: e.escolhido, atributos: e.atributos, elementos: e.elementos };
      const porAba = {
        digimons: { party: e.party, storage: e.storage, ativo: e.ativo },
        cacadas: { party: e.party, storage: e.storage, zonas: e.zonas, zonasWiki: e.zonasWiki, zonaAtual: e.zonaAtual, ocupado: Boolean(extra.ocupado) },
        mercado: { mercado: e.mercado, criterios: e.criterios },
        registro: { log: e.log },
      };
      const assinatura = JSON.stringify([base, porAba[e.aba]]);
      if (assinatura === ultimaAssinatura) return;
      ultimaAssinatura = assinatura;
      const foco = raizSombra.activeElement?.getAttribute?.('name');
      const partes = e.aba === 'cacadas' ? abaCacadas(e, extra) : e.aba === 'mercado' ? abaMercado(e) : e.aba === 'registro' ? abaRegistro(e) : abaDigimons(e);
      if (e.aba !== 'mercado') formCriterios = null;
      conteudo.replaceChildren(...partes);
      if (foco) conteudo.querySelector(`[name="${foco}"]`)?.focus();
    }

    return { host, atualizar };
  }

  raiz.EvoLogica = raiz.EvoLogica ?? {};
  raiz.EvoLogica.painel = Object.freeze({ criar });
})(globalThis);
