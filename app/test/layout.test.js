import { describe, it, expect } from 'vitest';
import { bestColumns, fitZoom } from '../src/shared/layout.js';

describe('bestColumns', () => {
  it('casos simples', () => {
    expect(bestColumns(0, 1000, 800)).toBe(1);
    expect(bestColumns(1, 1000, 800)).toBe(1);
    expect(bestColumns(4, 1600, 900)).toBe(2);
  });
  it('tela larga favorece mais colunas', () => {
    expect(bestColumns(3, 3000, 600)).toBe(3);
    expect(bestColumns(3, 600, 3000)).toBe(1);
  });
});

describe('fitZoom', () => {
  it('limita entre 0,25 e 1', () => {
    expect(fitZoom(1280)).toBe(1);
    expect(fitZoom(2560)).toBe(1);
    expect(fitZoom(640)).toBe(0.5);
    expect(fitZoom(100)).toBe(0.25);
    expect(fitZoom(0)).toBe(1);
  });
});
