// Cálculos de layout puros, usados pelo renderer e pelo main (e pelos testes).

/**
 * Escolhe o número de colunas que maximiza a área útil da menor célula,
 * respeitando a proporção do jogo (16:9 por padrão).
 */
export function bestColumns(count, width, height, aspect = 16 / 9) {
  if (count <= 1 || width <= 0 || height <= 0) return 1;
  let best = 1;
  let bestArea = -1;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const cellW = width / cols;
    const cellH = height / rows;
    // área do maior retângulo com a proporção desejada dentro da célula
    const w = Math.min(cellW, cellH * aspect);
    const area = w * (w / aspect);
    if (area > bestArea + 1e-6) {
      bestArea = area;
      best = cols;
    }
  }
  return best;
}

/** Zoom para o jogo "caber" na largura da célula (jogos idle costumam ser desenhados para ~1280 px). */
export function fitZoom(cellWidth, baseWidth = 1280) {
  if (!(cellWidth > 0)) return 1;
  return Math.min(1, Math.max(0.25, Math.round((cellWidth / baseWidth) * 100) / 100));
}
