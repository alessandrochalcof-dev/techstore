import { describe, expect, it } from 'vitest';
import { PAGE_SIZE, formatPrice, productQuery } from '../src/api/catalog';

describe('productQuery', () => {
  it('omite filtros vacíos y fija la paginación', () => {
    expect(productQuery({ q: '  ', category: '', page: 1 })).toBe(`page=1&pageSize=${PAGE_SIZE}`);
  });

  it('incluye búsqueda y categoría codificadas', () => {
    const qs = new URLSearchParams(
      productQuery({ q: ' mx master ', category: 'Periféricos', page: 3 }),
    );
    expect(Object.fromEntries(qs)).toEqual({
      q: 'mx master',
      category: 'Periféricos',
      page: '3',
      pageSize: String(PAGE_SIZE),
    });
  });

  it('nunca pide una página menor que 1', () => {
    expect(productQuery({ q: '', category: '', page: 0 })).toContain('page=1');
  });
});

describe('formatPrice', () => {
  it('convierte céntimos a USD', () => {
    expect(formatPrice(129999)).toMatch(/1[.,\s]?299[.,]99/);
  });
});
