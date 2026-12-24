import { describe, expect, it } from 'vitest';
import {
  generateSpineWithRetry,
  generateVolumeWithRetry,
  parseSpine,
  parseVolumeOutline,
  renderSpineMarkdown,
  summarizeVolume,
  validateSpine,
  validateVolumeOutline,
  type Spine,
} from '@/domain/pipeline/spine';
import type { FetchLike, Provider, StreamEvent } from '@/agent/providers/types';

/**
 * 500 章蓝图的结构测试：
 * 1) 校验器能抓住不合规的脊柱（幕/卷不连续、能力没有代价、卷过大）；
 * 2) 解析器对脏输出（缺字段、序号跳号、节拍不足）能降级而不是抛异常；
 * 3) 生成流程在「第一次不合规」时会带着问题清单重试，最终产出合规脊柱；
 * 4) 500 章规模的卷纲：50 章 × 10 卷，序号连续、每章有目标与节拍。
 */

function scriptedProvider(responder: (system: string, user: string, call: number) => string): Provider {
  let call = 0;
  return {
    kind: 'compatible',
    async *stream(request): AsyncGenerator<StreamEvent> {
      call += 1;
      const text = responder(request.system ?? '', request.messages.map((m) => ('content' in m ? m.content : '')).join('\n'), call);
      yield { type: 'text', delta: text };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}

const CONFIG = { apiKey: 'test', fetchImpl: fetch as unknown as FetchLike };

function goodSpine(total = 500): Spine {
  return {
    era: { from: 2000, to: 2023, anchor: '千禧年至疫后' },
    protagonist: '重生为 12 岁初中生的前视频审核员',
    ability: { rule: '模糊大众记忆', cost: '头痛失眠', ceiling: '不知具体时间与数据' },
    throughline: '改善家境→谨慎预言→被国家发现→合作开发记忆',
    acts: [
      { idx: 1, title: '寒门', goal: '改善家境', from: 1, to: 100, turns: ['首次应验', '差点害家人'] },
      { idx: 2, title: '风起', goal: '谨慎预言', from: 101, to: 200, turns: ['救人暴露', '被盯上'] },
      { idx: 3, title: '庙堂', goal: '被国家发现', from: 201, to: 300, turns: ['正式接触', '入编'] },
      { idx: 4, title: '重器', goal: '深度参与', from: 301, to: 400, turns: ['预判失误', '健康崩'] },
      { idx: 5, title: '归海', goal: '体系化与退场', from: 401, to: 500, turns: ['终极预言', '功成身退'] },
    ],
    volumes: Array.from({ length: 10 }, (_, index) => ({
      idx: index + 1,
      title: `第${index + 1}卷`,
      arcGoal: `卷${index + 1}目标`,
      from: index * 50 + 1,
      to: index * 50 + 50,
      conflict: `卷${index + 1}冲突`,
      hook: `卷${index + 1}钩子`,
    })),
    milestones: Array.from({ length: 10 }, (_, index) => ({
      chapter: index * 50 + 50,
      event: `节点${index + 1}`,
    })),
  };
}

describe('脊柱校验', () => {
  it('合规脊柱没有问题', () => {
    expect(validateSpine(goodSpine(), 500)).toEqual([]);
  });

  it('幕区间断开会被抓出', () => {
    const spine = goodSpine();
    spine.acts[2].from = 210; // 200 → 210 之间留空
    const problems = validateSpine(spine, 500);
    expect(problems.join(' ')).toContain('不连续');
  });

  it('卷没覆盖到最后一章会被抓出', () => {
    const spine = goodSpine();
    spine.volumes[9].to = 480;
    expect(validateSpine(spine, 500).join(' ')).toContain('未覆盖到第 500 章');
  });

  it('能力缺少代价或天花板会被抓出', () => {
    const spine = goodSpine();
    spine.ability.cost = '';
    const problems = validateSpine(spine, 500);
    expect(problems.join(' ')).toContain('缺少能力代价');
  });

  it('幕数不是 5 会被抓出', () => {
    const spine = goodSpine();
    spine.acts = spine.acts.slice(0, 4);
    expect(validateSpine(spine, 500).join(' ')).toContain('幕数应为 5');
  });

  it('小规模作品按比例放宽卷大小（12 章 5 卷不报错）', () => {
    const small: Spine = {
      ...goodSpine(12),
      acts: [
        { idx: 1, title: 'a', goal: 'g', from: 1, to: 3, turns: [] },
        { idx: 2, title: 'b', goal: 'g', from: 4, to: 6, turns: [] },
        { idx: 3, title: 'c', goal: 'g', from: 7, to: 8, turns: [] },
        { idx: 4, title: 'd', goal: 'g', from: 9, to: 10, turns: [] },
        { idx: 5, title: 'e', goal: 'g', from: 11, to: 12, turns: [] },
      ],
      volumes: [
        { idx: 1, title: 'v1', arcGoal: 'g', from: 1, to: 3, conflict: 'c', hook: 'h' },
        { idx: 2, title: 'v2', arcGoal: 'g', from: 4, to: 6, conflict: 'c', hook: 'h' },
        { idx: 3, title: 'v3', arcGoal: 'g', from: 7, to: 8, conflict: 'c', hook: 'h' },
        { idx: 4, title: 'v4', arcGoal: 'g', from: 9, to: 10, conflict: 'c', hook: 'h' },
        { idx: 5, title: 'v5', arcGoal: 'g', from: 11, to: 12, conflict: 'c', hook: 'h' },
      ],
    };
    expect(validateSpine(small, 12)).toEqual([]);
  });
});

describe('解析容错', () => {
  it('缺字段时降级为空串而不抛异常', () => {
    const spine = parseSpine(JSON.stringify({ acts: [], volumes: [] }));
    expect(spine.throughline).toBe('');
    expect(spine.ability.rule).toBe('');
    expect(spine.volumes).toEqual([]);
  });

  it('非 JSON 输出得到空脊柱而不是崩溃', () => {
    const spine = parseSpine('抱歉，我无法完成');
    expect(spine.acts).toEqual([]);
    expect(spine.volumes).toEqual([]);
  });

  it('卷纲跳号/缺章会被校验器抓出', () => {
    const volume = { idx: 1, title: 'v', arcGoal: 'g', from: 1, to: 3, conflict: '', hook: '' };
    const outline = parseVolumeOutline(
      JSON.stringify({
        chapters: [
          { idx: 1, title: 'a', goal: 'g', beats: ['b1', 'b2'] },
          { idx: 3, title: 'c', goal: 'g', beats: ['b1', 'b2'] },
        ],
      }),
      1,
      1,
      3
    );
    const problems = validateVolumeOutline(outline, volume);
    expect(problems.join(' ')).toContain('章节数应为 3');
  });

  it('节拍不足 2 条会被抓出', () => {
    const volume = { idx: 1, title: 'v', arcGoal: 'g', from: 1, to: 1, conflict: '', hook: '' };
    const outline = parseVolumeOutline(
      JSON.stringify({ chapters: [{ idx: 1, title: 'a', goal: 'g', beats: ['only'] }] }),
      1,
      1,
      1
    );
    expect(validateVolumeOutline(outline, volume).join(' ')).toContain('节拍不足');
  });
});

describe('生成流程（脚本化模型）', () => {
  it('第一次不合规 → 带问题清单重试 → 第二次合规', async () => {
    const provider = scriptedProvider((system, user, call) => {
      if (system.includes('总架构师')) {
        if (call === 1) {
          // 第一版：卷只到 400，且能力没有代价
          const broken = goodSpine();
          broken.volumes[9].to = 400;
          broken.ability.cost = '';
          return JSON.stringify(broken);
        }
        return JSON.stringify(goodSpine());
      }
      return '{}';
    });

    const result = await generateSpineWithRetry({
      provider,
      config: CONFIG,
      model: 'scripted',
      inspiration: '测试灵感',
      totalChapters: 500,
      targetWords: 3000,
      constraints: ['五幕', '分卷覆盖 1..500'],
      maxAttempts: 3,
    });

    expect(result.attempts).toBe(2);
    expect(result.problems).toEqual([]);
    expect(result.spine.volumes.at(-1)?.to).toBe(500);
  }, 30_000);

  it('500 章卷纲：50 章一卷，序号连续、目标与节拍齐全', async () => {
    const provider = scriptedProvider((system, user) => {
      if (!system.includes('卷纲作者')) return '{}';
      // 本卷：第5卷《第5卷》，251–300 章，共 50 章
      const fromMatch = /，(\d+)–(\d+) 章/.exec(user);
      const from = Number(fromMatch?.[1] ?? 1);
      const to = Number(fromMatch?.[2] ?? 50);
      const volumeIdx = Number(/本卷：第(\d+)卷/.exec(user)?.[1] ?? 1);
      const chapters = [];
      for (let idx = from; idx <= to; idx += 1) {
        chapters.push({
          idx,
          title: `第${idx}章`,
          goal: `推进第${idx}个节点`,
          beats: [`场景${idx}-1`, `场景${idx}-2`],
        });
      }
      return JSON.stringify({ volumeIdx, arcGoal: '卷目标', cast: [], props: [], chapters });
    });

    const spine = goodSpine();
    const volume = spine.volumes[4];
    const result = await generateVolumeWithRetry({
      provider,
      config: CONFIG,
      model: 'scripted',
      spine,
      volume,
      inspiration: '测试',
      maxAttempts: 2,
    });

    expect(result.problems).toEqual([]);
    expect(result.outline.chapters).toHaveLength(50);
    // spine.volumes[4] = 第 5 卷，区间 201–250
    expect(result.outline.chapters[0].idx).toBe(201);
    expect(result.outline.chapters.at(-1)?.idx).toBe(250);
    expect(result.outline.chapters.every((chapter) => chapter.beats.length >= 2)).toBe(true);
    const summary = summarizeVolume(result.outline);
    expect(summary).toContain('第201章');
  }, 30_000);
});

describe('渲染', () => {
  it('脊柱 Markdown 含五幕、分卷与关键节点', () => {
    const markdown = renderSpineMarkdown(goodSpine(), { title: '二〇〇〇的回声', totalChapters: 500 });
    expect(markdown).toContain('# 《二〇〇〇的回声》全书蓝图');
    expect(markdown).toContain('## 金手指边界');
    expect(markdown).toContain('## 五幕结构');
    expect(markdown).toContain('## 分卷');
    expect(markdown).toContain('## 关键节点');
    expect(markdown.split('\n').filter((line) => line.startsWith('| 1 |')).length).toBeGreaterThan(0);
  });
});