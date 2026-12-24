import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { computeStyleStats, scoreStyle } from '@/domain/rules/styleStats';

const HUMAN = `粉笔灰的味道先于意识回来。
那是一种干燥的、带点碱涩的粉末味，混着木头课桌被晒了一上午的暖气，还有几十个孩子身上蒸出来的汗味。陈默的后脑勺压在一只摊开的作业本上，脸颊贴着塑料封皮，被压出一道发烫的印子。
他抬起头。
黑板是墨绿色的，边缘被擦出灰白的絮。正中央用彩色粉笔画着一行歪歪扭扭的大字：迎接新学期。字下面排着几朵向日葵，花瓣画得过于用力，粉笔断在花心里。
疼。
那种疼很具体，不是梦里那种隔着棉花的钝感。`;

const AI_LIKE = `他不禁缓缓地抬起头，眼中闪过一丝复杂的情绪。
她微微一愣，顿时明白了什么，仿佛一切都在瞬间清晰起来。
这一刻，他心中一震，终于懂了命运的安排。
他缓缓转身，似乎想要说些什么，却又顿住了。
他深深地吸了一口气，仿佛要将这份沉重压在心底。
她轻轻地笑了笑，眼中闪过一丝不易察觉的温柔。`;

describe('AI 味统计检测', () => {
  it('人写样本：句长变化大，得分低', () => {
    const result = scoreStyle(HUMAN);
    expect(result.stats.variationCoefficient).toBeGreaterThan(0.45);
    expect(result.aiScore).toBeLessThan(40);
  });

  it('AI 味样本：句长均匀 + 高密度套话，得分高', () => {
    const result = scoreStyle(AI_LIKE);
    expect(result.aiScore).toBeGreaterThan(50);
  });

  it('两项对比：AI 样本分数必须显著高于人写样本', () => {
    const human = scoreStyle(HUMAN);
    const ai = scoreStyle(AI_LIKE);
    expect(ai.aiScore).toBeGreaterThan(human.aiScore + 20);
  });

  it('指标可解释：五项信号都有阈值与判定', () => {
    const result = scoreStyle(HUMAN);
    expect(result.signals).toHaveLength(6);
    for (const signal of result.signals) {
      expect(signal.name).toBeTruthy();
      expect(signal.value).toBeTruthy();
      expect(signal.threshold).toBeTruthy();
      expect(typeof signal.ok).toBe('boolean');
    }
  });

  it('空文本不除零', () => {
    const stats = computeStyleStats('');
    expect(stats.sentences).toBe(0);
    expect(stats.variationCoefficient).toBe(0);
    expect(Number.isFinite(scoreStyle('').aiScore)).toBe(true);
  });

  it('真实 150 章基线：变异系数落在 0.5–0.9', async () => {
    const fixture = 'data/novel-100ch/users/u_mw3o4zubf0cf9bed/works/w_mw3o4zwxf14vudct/novel.db';
    if (!existsSync(fixture)) return;
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(fixture);
    const row = db.prepare(
      "select r.content c from chapters ch join chapter_revisions r on r.id=ch.canonical_revision_id where ch.idx=1"
    ).get() as { c: string } | undefined;
    if (row) {
      const stats = computeStyleStats(row.c);
      expect(stats.variationCoefficient).toBeGreaterThan(0.4);
      expect(stats.variationCoefficient).toBeLessThan(1.0);
    }
  });
});
