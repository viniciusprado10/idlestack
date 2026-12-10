// Evo Assistente: regras de jogo escritas do zero a partir das regras PÚBLICAS da wiki do Evolution Idle World
// (páginas Raridade, Power, XP e níveis, Atributos e Caçadas). Nenhuma tabela de espécie ou zona do jogo aqui.
(function (raiz) {
  'use strict';

  // Triângulo de atributo: Data > Vaccine > Virus > Data. Com vantagem ×1,5, em desvantagem ×0,8.
  const VENCE = { Data: 'Vaccine', Vaccine: 'Virus', Virus: 'Data' };
  const ATRIBUTOS = Object.keys(VENCE);

  function multiplicadorAtributo(meu, alvo) {
    if (!VENCE[meu] || !VENCE[alvo]) return 1;
    if (VENCE[meu] === alvo) return 1.5;
    if (VENCE[alvo] === meu) return 0.8;
    return 1;
  }

  // Faixa do bônus individual (%) e perfeição máxima (p.p.) por qualidade (wiki "Raridade").
  const FAIXAS = {
    comum: { min: 0.1, max: 4.99, perfeicao: 2.5 },
    incomum: { min: 5, max: 9.99, perfeicao: 5 },
    raro: { min: 10, max: 14.99, perfeicao: 7.5 },
    epico: { min: 15, max: 19.99, perfeicao: 10 },
    lendario: { min: 20, max: 24.99, perfeicao: 25 },
  };

  // Nota pelo bônus final (%): D < 5, C < 15, B < 25, A < 35, S < 45, SS < 50, SSS >= 50.
  const NOTAS = [
    [5, 'D'],
    [15, 'C'],
    [25, 'B'],
    [35, 'A'],
    [45, 'S'],
    [50, 'SS'],
  ];
  const ORDEM_NOTAS = ['D', 'C', 'B', 'A', 'S', 'SS', 'SSS'];

  /**
   * Roll da qualidade em % (o jogo manda como multiplicador: 1,225 = 22,5%). Usa base_roll (sem a escada do
   * Prismatic) quando existe, senão rarity_bonus.
   */
  function rollPercentual(d) {
    const v = typeof d?.roll === 'number' && d.roll > 0 ? d.roll : d?.bonus;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
    if (v >= 1 && v < 1.6) return (v - 1) * 100;
    if (v < 1) return v * 100;
    return v;
  }

  /** Extra de perfeição (p.p.): cresce com o quadrado da posição do roll na faixa da qualidade. */
  function perfeicao(raridade, pct) {
    const f = FAIXAS[raridade];
    if (!f || typeof pct !== 'number') return 0;
    const pos = Math.min(1, Math.max(0, (pct - f.min) / (f.max - f.min)));
    return f.perfeicao * pos * pos;
  }

  /** Pontos dos traços: 0,5 p.p. por tier (I = 0,5 ... V = 2,5). */
  function pontosTracos(tracos) {
    if (!Array.isArray(tracos)) return 0;
    return tracos.reduce((s, t) => s + (Number.isInteger(t?.v) && t.v >= 1 && t.v <= 5 ? t.v * 0.5 : 0), 0);
  }

  function letraNota(total) {
    for (const [limite, letra] of NOTAS) if (total < limite - 1e-9) return letra;
    return 'SSS';
  }

  /** {letra, total} ou null se faltar o roll. */
  function nota(d) {
    const pct = rollPercentual(d);
    if (pct === null) return null;
    const raridade = FAIXAS[d.raridade] ? d.raridade : raridadeDoRoll(pct);
    const total = pct + perfeicao(raridade, pct) + pontosTracos(d.tracos);
    return { letra: letraNota(total), total: Math.round(total * 100) / 100 };
  }

  function raridadeDoRoll(pct) {
    for (const [nome, f] of Object.entries(FAIXAS)) if (pct <= f.max + 1e-9) return nome;
    return 'lendario';
  }

  function compararNotas(a, b) {
    return ORDEM_NOTAS.indexOf(a) - ORDEM_NOTAS.indexOf(b);
  }

  // Power (wiki "Power"): média geométrica de DPS e vida efetiva. Valores padrão de acerto (88%), crítico
  // (8% × 1,5) e esquiva (5%), conferidos contra os exemplos publicados na wiki (Botamon 8, Agumon 154).
  // Espécies com acerto/esquiva próprios e bônus do tamer (cartas, passivas) não entram: é uma ESTIMATIVA.
  const PADRAO = { acerto: 0.88, chanceCritico: 0.08, multCritico: 1.5, esquiva: 0.05 };

  function power(d) {
    const { hpMax, atk, def, vel } = d ?? {};
    if (![hpMax, atk, def, vel].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) return null;
    const intervalo = Math.max(300, 1500 / (1 + vel * 0.05));
    const critico = 1 + PADRAO.chanceCritico * (PADRAO.multCritico - 1);
    const dps = ((atk * 1000) / intervalo) * PADRAO.acerto * critico;
    const ehp = (hpMax * (def + 10)) / 10 / (1 - PADRAO.esquiva);
    return Math.round(Math.sqrt(dps * ehp));
  }

  // XP (wiki "XP e níveis"): XP(L) = piso(10 × L^1,8) para subir de L para L+1, igual para todas as espécies;
  // teto no nível 500 (lá o XP não acumula).
  const NIVEL_MAX = 500;

  /** XP para subir do nível L para L+1 (0 no nível máximo). */
  function xpParaSubir(nivel) {
    if (!Number.isInteger(nivel) || nivel < 1 || nivel >= NIVEL_MAX) return 0;
    return Math.floor(10 * Math.pow(nivel, 1.8));
  }

  const acumulado = [0, 0]; // acumulado[L] = XP total do Lv 1 até chegar ao Lv L
  /** XP acumulado desde o Lv 1 até chegar ao nível L. */
  function xpAcumulado(nivel) {
    const L = Math.min(NIVEL_MAX, Math.max(1, Math.floor(nivel)));
    for (let k = acumulado.length; k <= L; k++) acumulado[k] = acumulado[k - 1] + xpParaSubir(k - 1);
    return acumulado[L];
  }

  /** XP que falta do nível L (com xpAtual já na barra) até chegar ao nível alvo. */
  function xpAte(nivel, alvo, xpAtual = 0) {
    if (!Number.isInteger(nivel) || alvo <= nivel) return 0;
    return Math.max(0, xpAcumulado(alvo) - xpAcumulado(nivel) - (Number.isFinite(xpAtual) ? xpAtual : 0));
  }

  /** Fator de XP por abate: até 5 níveis acima do mob vale cheio; depois −4% por nível, piso de 10%. */
  function fatorXp(nivel, nivelMob) {
    const dif = nivel - nivelMob;
    if (dif <= 5) return 1;
    return Math.max(0.1, 1 - 0.04 * (dif - 5));
  }

  // Modos das caçadas/áreas (wiki "Caçadas"): inimigos com HP/ATQ/DEF ×2/×4/×6 e XP/Bits/drops ×1,5/×2/×3.
  const MODOS = Object.freeze({
    normal: { nome: 'Normal', forca: 1, premio: 1 },
    hard: { nome: 'Hard', forca: 2, premio: 1.5 },
    pesadelo: { nome: 'Pesadelo', forca: 4, premio: 2 },
    inferno: { nome: 'Inferno', forca: 6, premio: 3 },
  });

  // Elementos (wiki "Atributos"): NÃO mudam o dano. Cada elemento aplica um debuff; contra o elemento que ele
  // vence a CHANCE do debuff é ×1,5, contra o que o vence é ×0,5. Ciclos: Fogo > Gelo > Água > Fogo;
  // Vento > Planta > Terra > Vento; Elétrico > Aço > Luz > Trevas > Elétrico. Neutro não tem vantagem.
  const ELEMENTO_VENCE = { fogo: 'gelo', gelo: 'agua', agua: 'fogo', vento: 'planta', planta: 'terra', terra: 'vento', eletrico: 'aco', aco: 'luz', luz: 'trevas', trevas: 'eletrico', trovao: 'aco' };
  const chaveElemento = (v) =>
    typeof v === 'string'
      ? v
          .normalize('NFD')
          .replace(/[^a-z]/gi, '')
          .trim()
          .toLowerCase()
      : '';

  /** Multiplicador da CHANCE de debuff do elemento `meu` contra o elemento `alvo` (1 se não houver relação). */
  function multiplicadorDebuff(meu, alvo) {
    const a = chaveElemento(meu) === 'trovao' ? 'eletrico' : chaveElemento(meu);
    const b = chaveElemento(alvo) === 'trovao' ? 'eletrico' : chaveElemento(alvo);
    if (!ELEMENTO_VENCE[a] || !ELEMENTO_VENCE[b]) return 1;
    if (ELEMENTO_VENCE[a] === b) return 1.5;
    if (ELEMENTO_VENCE[b] === a) return 0.5;
    return 1;
  }

  raiz.EvoLogica = raiz.EvoLogica ?? {};
  raiz.EvoLogica.regras = Object.freeze({
    ATRIBUTOS,
    ORDEM_NOTAS,
    FAIXAS,
    multiplicadorAtributo,
    rollPercentual,
    perfeicao,
    pontosTracos,
    letraNota,
    nota,
    compararNotas,
    power,
    NIVEL_MAX,
    MODOS,
    xpParaSubir,
    xpAcumulado,
    xpAte,
    fatorXp,
    multiplicadorDebuff,
  });
})(globalThis);
