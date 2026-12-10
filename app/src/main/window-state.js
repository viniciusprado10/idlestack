// Janela lembrada (rodada 6): tamanho, posição e maximizado. Lógica pura (sem Electron), testada em
// test/rodada6.test.js. O main.js grava `config.window` e chama `restoreWindowBounds` ao criar a janela.

/** Quanto da janela precisa ficar dentro da área útil de alguma tela para a posição valer (px). */
export const MIN_VISIBLE = 100;

function visibleArea(rect, area) {
  const w = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
  const h = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
  return { w: Math.max(0, w), h: Math.max(0, h) };
}

/**
 * Retângulo da janela ao abrir. `saved` = config.window ({ x, y, width, height }); `displays` = screen.getAllDisplays();
 * `primary` = screen.getPrimaryDisplay(). Posição gravada que não mostra ao menos MIN_VISIBLE×MIN_VISIBLE px (a
 * barra de título incluída) em alguma tela → centraliza na tela principal. O tamanho nunca passa da área útil dela.
 * Devolve { x, y, width, height, centered }.
 */
export function restoreWindowBounds(saved, displays, primary) {
  const area = primary?.workArea ?? primary?.bounds ?? { x: 0, y: 0, width: 1280, height: 800 };
  const width = Math.min(Math.round(saved?.width ?? 1280), area.width);
  const height = Math.min(Math.round(saved?.height ?? 800), area.height);
  const { x, y } = saved ?? {};
  if (Number.isFinite(x) && Number.isFinite(y)) {
    const rect = { x, y, width, height };
    const titleBar = { x, y, width, height: Math.min(height, 40) };
    const ok = (Array.isArray(displays) ? displays : []).some((d) => {
      const a = d?.workArea ?? d?.bounds;
      if (!a) return false;
      const v = visibleArea(rect, a);
      return v.w >= Math.min(MIN_VISIBLE, width) && v.h >= Math.min(MIN_VISIBLE, height) && visibleArea(titleBar, a).w > 0 && visibleArea(titleBar, a).h > 0;
    });
    if (ok) return { x, y, width, height, centered: false };
  }
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
    centered: true,
  };
}

/** O que gravar: o retângulo "normal" (fora do maximizado) e se está maximizada. Minimizada não grava. */
export function windowToSave({ normalBounds, maximized, minimized }) {
  if (minimized || !normalBounds) return null;
  const { x, y, width, height } = normalBounds;
  return { x, y, width, height, maximized: maximized === true };
}
