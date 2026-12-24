import { describe, expect, it } from 'vitest';
import { buildOutlinePrompt, parseOutline } from '@/domain/pipeline/outlineSchema';

describe('章纲提示词', () => {
  it('包含作品信息、起始章与已有章节', () => {
    const prompt = buildOutlinePrompt({
      title: '渡口夜航',
      genre: '悬疑',
      premise: '少年替亡父摆渡',
      protagonist: '沈舟',
      person: 'third',
      voice: 'limited',
      styleJson: JSON.stringify({ tone: '冷峻克制' }),
      startIdx: 5,
      count: 10,
      existing: [
        { idx: 1, title: '开篇' },
        { idx: 4, title: '夜客' },
      ],
    });
    expect(prompt).toContain('书名：渡口夜航');
    expect(prompt).toContain('主角：沈舟');
    expect(prompt).toContain('第 5 到 14 章');
    expect(prompt).toContain('第4章 夜客');
    expect(prompt).toContain('文风：冷峻克制');
  });
});

describe('章纲解析', () => {
  it('按起始章连续编号并截断到 count', () => {
    const raw = JSON.stringify({
      volumeTitle: '第一卷 夜渡',
      arcGoal: '查清父亲死因',
      chapters: [
        { idx: 1, title: '开篇', goal: '暴露处境', beats: ['雨夜摆渡', '船上多一人'] },
        { idx: 2, title: '夜客', goal: '引出规则', beats: ['乘客不说话'] },
        { idx: 3, title: '第三', goal: '推进', beats: [] },
      ],
    });
    const outline = parseOutline(raw, 5, 2);
    expect(outline.volumeTitle).toBe('第一卷 夜渡');
    expect(outline.chapters).toHaveLength(2);
    expect(outline.chapters[0].idx).toBe(5);
    expect(outline.chapters[1].idx).toBe(6);
    expect(outline.chapters[0].beats).toHaveLength(2);
  });

  it('缺标题时用目标或占位，空数组会抛错', () => {
    const outline = parseOutline(
      JSON.stringify({ chapters: [{ goal: '只有目标' }, { title: '有标题' }] }),
      1,
      5
    );
    expect(outline.chapters[0].title).toBe('只有目标');
    expect(outline.chapters[1].title).toBe('有标题');
    expect(() => parseOutline('{}', 1, 3)).toThrow();
  });

  it('代码块包裹也能提取', () => {
    const outline = parseOutline('```json\n{"chapters":[{"title":"雨中","goal":"开场"}]}\n```', 1, 3);
    expect(outline.chapters[0].title).toBe('雨中');
  });
});