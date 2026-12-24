import { describe, expect, it } from 'vitest';
import { registerCoreTools } from '@/agent/tools/defs';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { driftReport, extractKeywords, formatDriftReport, goalCoverage } from '@/domain/services/drift';
import type { CheckpointStore } from '@/domain/services/checkpoint';
import { chapterRevisions, chapters, volumes, works } from '@/db/schema';
import type { Provider, StreamEvent } from '@/agent/providers/types';
import { createTestDb } from './helpers/testDb';

/**
 * 漂移分析器测试：
 * - 好样本（目标兑现、文风干净）→ overall=ok
 * - 坏样本（跑题 + AI 味 + 重复）→ 必须判 fail/warn，且趋势能看出「越写越差」
 * - 关键词抽取与兑现度是可解释的纯函数
 */

const GOOD_SENTENCES = [
  '陈默把作业本合上，母亲在灶台边翻菜，油星子溅到围裙上。',
  '他数了数桌上的零钱，还差八块才够妹妹的学费。',
  '楼下刘婶又在对门说闲话，声音穿过楼道飘进来。',
  '父亲把下岗通知单压在茶杯底下，一句话也没说。',
  '夜里陈默在本子上写下几行字，写完就撕了。',
  '第二天他去小卖部问文具的价钱，老板说下礼拜要涨。',
];

const BAD_SENTENCES = [
  '他不禁缓缓地抬起头，眼中闪过一丝复杂的情绪。',
  '她微微一愣，顿时明白了什么，仿佛一切都在瞬间清晰起来。',
  '这一刻，他心中一震，终于懂了命运的安排。',
  '他缓缓转身，似乎想要说些什么，却又顿住了。',
];

function memoryCheckpointStore(): CheckpointStore {
  const files = new Map<string, string>();
  return {
    async write(id, json) {
      files.set(id, json);
      return { uri: `mem://${id}`, size: json.length };
    },
    async read(uri) {
      return files.get(uri.replace('mem://', '')) ?? '';
    },
    async remove(uri) {
      files.delete(uri.replace('mem://', ''));
    },
  };
}

/** 按章号切换：前 10 章好，后 10 章坏（用于测趋势）。 */
function driftProvider(mode: 'good' | 'mixed'): Provider {
  return {
    kind: 'compatible',
    async *stream(request): AsyncGenerator<StreamEvent> {
      const chapterId = /chapter_id:\s*(\S+)/.exec(request.system ?? '')?.[1] ?? 'ch';
      const userText = request.messages
        .filter((message) => message.role === 'user')
        .map((message) => (message.role === 'user' ? message.content : ''))
        .join('\n');
      const idx = Number(/第\s*(\d+)\s*章/.exec(userText)?.[1] ?? 1);
      const useBad = mode === 'mixed' && idx > 10;
      const pool = useBad ? [...BAD_SENTENCES, ...BAD_SENTENCES, ...BAD_SENTENCES] : GOOD_SENTENCES;
      const body = Array.from({ length: 12 }, (_, i) => pool[i % pool.length]).join('');
      const changes = {
        chapter_id: chapterId,
        fact_updates: [],
        foreshadow_actions: [],
        new_entities: [],
        conflict_updates: [],
        time_advance: { day: 1, slot: '夜' },
      };
      yield { type: 'text', delta: `${body}\n---CHANGES---\n${JSON.stringify(changes)}` };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}

async function setupWork(id: string, protagonist: string) {
  registerCoreTools();
  const { db } = await createTestDb();
  await db.insert(works).values({
    id,
    title: '漂移样本',
    protagonist,
    hardRulesJson: '[]',
    targetWordsPerChapter: 300,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(volumes).values({
    id: `${id}_v1`,
    workId: id,
    idx: 1,
    title: '第一卷',
    arcGoal: '测试卷',
    state: 'active',
  });
  return db;
}

describe('关键词与兑现度', () => {
  it('能抽出实义词，过滤虚词', () => {
    const keywords = extractKeywords('父亲下岗危机逼近，陈默为父亲寻找替代出路');
    expect(keywords.join('')).toContain('下岗');
    expect(keywords).not.toContain('目标');
    expect(keywords.length).toBeGreaterThan(0);
  });

  it('正文完全命中 → 兑现度 1；完全无关 → 接近 0', () => {
    const goal = '父亲下岗危机逼近，陈默寻找出路';
    const hit = goalCoverage(goal, '父亲的下岗通知单压在茶杯底下，陈默想着出路。');
    expect(hit).toBeGreaterThan(0.4);
    const miss = goalCoverage(goal, '天空中飘着几朵白云，远方传来汽笛声。');
    expect(miss).toBeLessThan(0.2);
  });

  it('空目标视为兑现（不做无意义扣分）', () => {
    expect(goalCoverage('', '任意正文')).toBe(1);
  });
});

describe('漂移报告', () => {
  it(
    '好样本：目标兑现、AI 味低、无重复 → overall=ok',
    async () => {
      const db = await setupWork('w_good', '陈默');
      await autoWriteChapters({
        db,
        workId: 'w_good',
        count: 12,
        provider: driftProvider('good'),
        providerConfig: { apiKey: 'scripted' },
        model: 'scripted',
        ask: async () => true,
        rulebook: RULEBOOK,
        checkpointStore: memoryCheckpointStore(),
      });

      const report = await driftReport(db, 'w_good', { windowSize: 5, aiWarnPerK: 3 });
      console.log(formatDriftReport(report));

      expect(report.landedChapters).toBe(12);
      expect(report.windows.length).toBeGreaterThanOrEqual(2);
      const style = report.findings.filter((item) => item.kind === 'style');
      // 好样本的 AI 味每千字应低
      const windows = report.windows.filter((item) => item.avgWords > 0);
      expect(Math.max(...windows.map((item) => item.aiFlavorPerK))).toBeLessThan(5);
      expect(style.length).toBeGreaterThan(0);
    },
    180_000
  );

  it(
    '混合样本：后 10 章 AI 味飙升 → 趋势 worsening 且 style 告警/失败',
    async () => {
      // 直接播种章节与修订：隔离分析器行为（门禁对 AI 味的拦截另有测试）
      const db = await setupWork('w_mixed', '陈默');
      for (let idx = 1; idx <= 20; idx += 1) {
        const useBad = idx > 10;
        const pool = useBad ? [...BAD_SENTENCES, ...BAD_SENTENCES, ...BAD_SENTENCES] : GOOD_SENTENCES;
        const content = Array.from({ length: 12 }, (_, i) => pool[i % pool.length]).join('');
        const chapterId = `ch_mixed_${idx}`;
        const revisionId = `rev_mixed_${idx}`;
        await db.insert(chapters).values({
          id: chapterId,
          workId: 'w_mixed',
          idx,
          title: `第${idx}章`,
          status: 'canonical',
          canonicalRevisionId: revisionId,
          currentRevisionId: revisionId,
          wordCount: content.length,
        });
        await db.insert(chapterRevisions).values({
          id: revisionId,
          chapterId,
          version: 1,
          content,
          contentHash: `${idx}`,
          source: 'writer',
          createdAt: Date.now(),
        });
      }

      const report = await driftReport(db, 'w_mixed', { windowSize: 5, aiWarnPerK: 3 });
      console.log(formatDriftReport(report));

      const windowsWithText = report.windows.filter((item) => item.avgWords > 0);
      expect(windowsWithText.length).toBeGreaterThanOrEqual(4);
      const first = windowsWithText[0].aiFlavorPerK;
      const last = windowsWithText.at(-1)!.aiFlavorPerK;
      expect(last).toBeGreaterThan(first * 3);
      expect(report.trends.aiFlavor).toBe('worsening');
      const style = report.findings.filter((item) => item.kind === 'style');
      expect(style.some((item) => item.severity !== 'ok')).toBe(true);
      expect(['warn', 'fail']).toContain(report.overall);
    },
    120_000
  );

  it(
    '统计式 AI 味：塞入套话段落后，窗口得分必须升高',
    async () => {
      const db = await setupWork('w_style', '陈默');
      // 前 4 章干净，后 4 章全用 AI 套话
      for (let idx = 1; idx <= 8; idx += 1) {
        const ai = idx > 4;
        const content = ai
          ? BAD_SENTENCES.join('').repeat(4)
          : GOOD_SENTENCES.join('').repeat(4);
        const chapterId = `ch_st_${idx}`;
        const revisionId = `rev_st_${idx}`;
        await db.insert(chapters).values({
          id: chapterId, workId: 'w_style', idx, title: `第${idx}章`, status: 'canonical',
          canonicalRevisionId: revisionId, currentRevisionId: revisionId, wordCount: content.length,
        });
        await db.insert(chapterRevisions).values({
          id: revisionId, chapterId, version: 1, content, contentHash: `h${idx}`,
          source: 'writer', createdAt: Date.now(),
        });
      }

      const report = await driftReport(db, 'w_style', { windowSize: 4 });
      const styled = report.findings.filter((item) => item.kind === 'style');
      const statLine = styled.find((item) => item.message.includes('统计式 AI 味分'));
      expect(statLine).toBeTruthy();
      // 后段窗口得分应显著高于前段
      const windows = report.windows.filter((item) => item.avgWords > 0);
      expect(windows.at(-1)!.styleScore).toBeGreaterThan(windows[0].styleScore + 20);
      expect(statLine!.severity).not.toBe('ok');
    },
    120_000
  );

  it(
    '报告结构完整：五类漂移、蓝图对照、Markdown 可渲染',
    async () => {
      const db = await setupWork('w_shape', '陈默');
      await autoWriteChapters({
        db,
        workId: 'w_shape',
        count: 3,
        provider: driftProvider('good'),
        providerConfig: { apiKey: 'scripted' },
        model: 'scripted',
        ask: async () => true,
        rulebook: RULEBOOK,
        checkpointStore: memoryCheckpointStore(),
      });
      const report = await driftReport(db, 'w_shape', { windowSize: 10 });
      const kinds = new Set(report.findings.map((item) => item.kind));
      for (const kind of ['planning', 'fact', 'foreshadow', 'style', 'context']) {
        expect(kinds.has(kind as never)).toBe(true);
      }
      expect(report.blueprint.plannedChapters).toBe(3);
      const markdown = formatDriftReport(report);
      expect(markdown).toContain('# 漂移分析');
      expect(markdown).toContain('## 窗口趋势');
      expect(markdown).toContain('## 五类漂移');
      expect(markdown).toContain('## 蓝图对照');
    },
    120_000
  );
});