import { describe, expect, it } from 'vitest';
import { GENRE_PACKS } from '@/domain/prompts/genrePacks';

describe('题材包', () => {
  it('25 个题材齐全且带题材锚点与世界观规则', () => {
    expect(GENRE_PACKS.length).toBe(25);
    for (const pack of GENRE_PACKS) {
      expect(pack.id).toMatch(/^genre-/);
      expect(pack.prompt).toContain('【题材锚点】');
      expect(pack.prompt).toContain('【世界观规则】');
    }
  });

  it('id 与 label 唯一', () => {
    const ids = new Set(GENRE_PACKS.map((item) => item.id));
    const labels = new Set(GENRE_PACKS.map((item) => item.label));
    expect(ids.size).toBe(GENRE_PACKS.length);
    expect(labels.size).toBe(GENRE_PACKS.length);
  });
});