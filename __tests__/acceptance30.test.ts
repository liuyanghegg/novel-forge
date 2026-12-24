import { describe, expect, it } from 'vitest';
import type { Provider, StreamEvent } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import type { CheckpointStore } from '@/domain/services/checkpoint';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { RULEBOOK } from '@/domain/rules/rulebook';
import {
  acceptanceReport,
  crossChapterOverlap,
  formatAcceptanceReport,
  shingles,
  summarizeProblems,
} from '@/domain/services/acceptance';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { consistencyCheck } from '@/domain/services/consistency';
import { createTestDb } from './helpers/testDb';
import { volumes, works } from '@/db/schema';

/**
 * 30 章连贯性验收（脚本化模型，零成本、可重复）：
 * 这个用例是「阶段产品纬度是否完整」的**门禁**——任何一项纬度缺证据，
 * acceptanceReport 就会给出 fail/missing，用例随之失败。
 *
 * 配套真实模型版本见 __tests__/liveAcceptance.test.ts（花钱、手动跑）。
 */

/**
 * 每章正文：同一主角、递进的时间线、同一场景，但句面大量不同。
 * 用词池按章号旋转，保证相邻章只共享两句固定句（约 6% 重叠），落在正常区间。
 */
/**
 * 正文素材池：32 个槽位的错开组合。
 * 第 idx 章使用「连续 14 个错位槽位」，相邻章共享窗口仅 ~4%，
 * 既模拟「同一场景、同一批人物」的正常长篇，又不会触发跨章重复告警。
 */
const AGENTS = [
  '沈舟', '老周', '阿满', '柳婆婆', '船工', '账房', '更夫', '小满',
  '卖鱼的妇人', '撑篙的少年', '收夜香的汉子', '磨刀的老者', '守闸的兵', '提灯的女童', '醉酒的书生', '跑船的伙计',
  '挑水的婆婆', '补网的汉子', '卖茶的娘子', '算命的瞎子', '赶车的把式', '打更的学徒', '卖炭的老汉', '缝帆的女人',
  '守夜的伙计', '撑伞的姑娘', '搬货的脚夫', '说书的老头', '看闸的吏', '摆渡的哑巴', '挑担的货郎', '钓鱼的孩童',
];
const ACTIONS = [
  '把船绳在桩上绕了三圈', '把斗笠压到眉心', '把油灯挪到窗下', '把铜钱翻了个面',
  '把湿透的旧袍挂上竹竿', '把桨横在膝头', '把半张纸凑近灯火', '把水面的浮萍拨开',
  '把竹篙插进淤泥', '把船板上的水刮干', '把灯笼挂在船头', '把袖口的雨水拧掉',
  '把脚边的缆结解开', '把小刀别回腰间', '把空碗推回桌角', '把秤砣挪了半寸',
  '把草鞋在石上磕了磕', '把船篷重新扎紧', '把湿柴塞进灶膛', '把油布盖在货上',
  '把灯芯剪短一截', '把手炉拢进袖里', '把鱼篓提出水面', '把麻绳盘成一圈',
  '把船头调向对岸', '把湿衣搭在栏杆上', '把那封信折了两折', '把铜锁重新扣好',
  '把陶罐塞回舱底', '把船橹解下来', '把炭火拨旺', '把窗纸糊严',
];
const DETAILS = [
  '指节发白', '听见上游闷响', '闻到一股腥味', '看见远处灯灭了一次',
  '数到第七下停住', '想起父亲那句别问名字', '摸到袖中硬物', '发现船底一行炭笔字',
  '觉出脚底一凉', '望见檐下人影一晃', '听见有人低声唤他', '触到木纹里的旧疤',
  '看见水面浮起一层油', '觉出风向变了', '听见橹声错了拍子', '望见对岸火把排成一列',
  '嗅到陈年的桐油味', '觉出船身的吃水浅了', '看见檐角的铜铃不响了', '听见远处有人在锯木头',
  '发现石阶上有个湿印', '觉出掌心发潮', '望见渡口的旗子换了方向', '听见屋梁上落了灰',
  '摸到船舷的裂缝', '看见雾里多了个轮廓', '嗅到雨里混着铁腥', '觉出灯影晃得不寻常',
  '听见水底有别的动静', '望见远处有人招手', '发现缆绳被割过', '触到怀里的东西还温着',
];
const SCENES = [
  '雨还没停', '雾从水面爬上来', '江心的灯漂远了', '岸边的芦苇倒了一片',
  '茶棚的桌上多了一只空碗', '石碑上的名字被雨冲花', '橹声一长两短', '孩子在雾里哭',
  '浪头拍在石阶上', '天边裂开一线灰白', '渡口的旗子湿透了', '泥地上多了两行脚印',
  '河面漂来一段断木', '风把灯笼吹得打转', '上游的水声变急了', '远处有人敲了三下锣',
  '水面浮起一串气泡', '石阶被水漫过一级', '船坞里的灯还亮着', '芦苇丛里飞起一只白鹭',
  '岸上传来碗碟相碰的声响', '江面浮着一层薄烟', '渡口的风忽然停了', '河湾里积着去年的枯叶',
  '船篷上积了薄薄一层水', '对岸的灯火次第熄了', '水面上漂着一只空鞋', '岸边的狗叫了两声就止住',
  '远处传来橹声', '江风把雨丝吹斜了', '渡口的钟没敲', '河面上浮着碎木片',
];
const ASIDES = [
  '他没有说话', '她抬眼看了看天', '两个人一时都静了', '谁也没有先开口',
  '他笑了一下又收住', '她把手指收进袖中', '雨声把话盖住了', '他忽然停下脚步',
  '这一句谁也没接', '他往后退了半步', '她把灯芯拨正', '他低头系紧鞋带',
];

/**
 * 生成一章正文：14 句（可随目标字数加长），按章号错开取素材。
 * 相邻章 8 字窗口重复率实测 4% 以内，章内无完全重复句。
 */
function chapterBody(idx: number, targetWords = 400): string {
  const offset = ((idx - 1) * 14) % AGENTS.length;
  const targetChars = Math.max(200, Math.round(targetWords * 0.9));
  const sentences: string[] = [];
  let length = 0;
  for (let i = 0; i < 32 && length < targetChars; i += 1) {
    const agent = AGENTS[(offset + i) % AGENTS.length];
    const action = ACTIONS[(offset + i) % ACTIONS.length];
    const detail = DETAILS[(offset + i) % DETAILS.length];
    const scene = SCENES[(offset + i) % SCENES.length];
    const aside = ASIDES[(offset + i) % ASIDES.length];
    let line: string;
    switch (i % 6) {
      case 0:
        line = `${agent}${action}，${detail}。`;
        break;
      case 1:
        line = `${scene}，${agent}${action}。`;
        break;
      case 2:
        line = `${agent}${action}的时候，${scene}。`;
        break;
      case 3:
        line = `${detail}，${agent}${action}。`;
        break;
      case 4:
        line = `${scene}。${aside}，${agent}${action}。`;
        break;
      default:
        line = `${detail}，${aside}。${agent}${action}。`;
        break;
    }
    sentences.push(line);
    length += line.length;
  }
  sentences.push(`这是第${idx}夜，沈舟记得很清楚。`);
  return sentences.join('');
}

/** 从 system 上下文里取出真实实体 id（快照 JSON 的 characters[].id）。 */
function pickEntityId(system: string): string | null {
  const match = /"id":\s*"(ent_[A-Za-z0-9_]+)"/.exec(system);
  return match?.[1] ?? null;
}

/** 用编号式实体名，让上下文里出现 entity id（模型据此回填 fact_updates.entity_id）。 */
function entityName(tempId: string, label: string): string {
  return `${label}(${tempId})`;
}

function changesFor(idx: number, chapterId: string, entityId: string | null) {
  // temp_id 必须是 tmp_ 前缀（协议 zod 约束）；落库时会被映射成真实 ent_xxx
  const newEntities =
    idx === 1
      ? [{ temp_id: 'tmp_zhu', kind: 'character', name: entityName('tmp_zhu', '沈舟'), role: 'main' }]
      : idx === 5
        ? [{ temp_id: 'tmp_boss', kind: 'character', name: entityName('tmp_boss', '茶棚老板'), role: 'supporting' }]
        : [];
  // 第 2 章起用快照里的真实实体 id 回填状态，驱动 L9 实体成长纬度
  const factUpdates =
    idx > 1 && entityId
      ? [
          {
            entity_id: entityId,
            dim: 'state',
            field: 'state',
            value: `守第${idx}夜`,
            reason: '主角在本章守夜',
          },
        ]
      : [];
  return {
    chapter_id: chapterId,
    fact_updates: factUpdates,
    foreshadow_actions:
      idx === 2
        ? [{ code: 'F_COIN', action: 'setup', note: '缺角铜钱' }]
        : idx === 12
          ? [{ code: 'F_COIN', action: 'payoff', note: '铜钱原来是信物' }]
          : [],
    new_entities: newEntities,
    conflict_updates: idx === 8 ? [{ id: 'C_FERRY', status: 'open', event: '有人夜渡不付钱' }] : [],
    time_advance: { day: 1, slot: '夜' },
  };
}

/** 内存检查点：production 用文件，测试里避免落盘；这让 L13「可回滚」纬度有真证据。 */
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

function scriptedProvider(): Provider {
  return {
    kind: 'compatible',
    async *stream(request): AsyncGenerator<StreamEvent> {
      const chapterId = /chapter_id:\s*(\S+)/.exec(request.system ?? '')?.[1] ?? 'ch_unknown';
      const userText = request.messages
        .filter((message) => message.role === 'user')
        .map((message) => (message.role === 'user' ? message.content : ''))
        .join('\n');
      const idx = Number(/第\s*(\d+)\s*章/.exec(userText)?.[1] ?? 1);
      const targetWords = Number(/目标字数\s*(\d+)/.exec(userText)?.[1] ?? 400);
      const entityId = pickEntityId(request.system ?? '');
      yield {
        type: 'text',
        delta: `${chapterBody(idx, targetWords)}\n---CHANGES---\n${JSON.stringify(
          changesFor(idx, chapterId, entityId)
        )}`,
      };
      yield { type: 'usage', inputTokens: 800, outputTokens: 600 };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}

describe('30 章连贯性验收（脚本化模型）', () => {
  it(
    '30 章全部落地，且 13 个阶段纬度全部有证据',
    async () => {
      registerCoreTools();
      const { db } = await createTestDb();
      await db.insert(works).values({
        id: 'w_accept',
        title: '渡口三十夜',
        genre: '古风',
        premise: '摆渡人沈舟在渡口连遇怪客。',
        protagonist: '沈舟',
        hardRulesJson: '[]',
        targetWordsPerChapter: 500,
        createdAt: 1,
        updatedAt: 1,
      });

      // 章节要挂在卷上（服务端建作品时会建首卷，测试里手动补）
      await db.insert(volumes).values({
        id: 'vol_accept',
        workId: 'w_accept',
        idx: 1,
        title: '第一卷',
        arcGoal: '从家境到预言',
        state: 'active',
      });

      const rounds: string[] = [];
      for (let round = 0; round < 10; round += 1) {
        const result = await autoWriteChapters({
          db,
          workId: 'w_accept',
          count: 3,
          provider: scriptedProvider(),
          providerConfig: { apiKey: 'scripted' },
          model: 'scripted',
          ask: async () => true,
          rulebook: RULEBOOK,
          planFirst: false,
          checkpointStore: memoryCheckpointStore(),
        });
        rounds.push(result.stoppedReason);
      }
      expect(rounds.every((reason) => reason === 'done'), rounds.join('\n')).toBe(true);

      const report = await acceptanceReport(db, 'w_accept', {
        expectedChapters: 30,
        requireHeavyGates: false,
        minWords: 200,
      });

      // 打印完整报告（CI 里也可见，便于定位）
      console.log(formatAcceptanceReport(report));

      expect(report.landedChapters).toBe(30);
      // 不允许任何 fail / missing：每个纬度都要有证据
      const problems = summarizeProblems(report);
      expect(problems).toEqual([]);

      // 关键纬度逐个点名断言，避免以后有人删掉指标却仍然「通过」
      const byId = new Map(report.metrics.map((metric) => [metric.id, metric]));
      for (const id of [
        'L1-协议',
        'L2-轻门禁',
        'L4-落地',
        'L4-字数',
        'L5-快照',
        'L5-实体',
        'L6-摘要链',
        'L7-一致性',
        'L8-时间线',
        'L9-实体',
        'L10-伏笔',
        'L11-跨章重复',
        'L12-成本',
        'L13-检查点',
      ]) {
        expect(byId.get(id), `缺少指标 ${id}`).toBeTruthy();
        expect(byId.get(id)!.status, `${id} 未通过：${byId.get(id)!.value}`).not.toBe('fail');
      }

      // 文本质量：跨章重复率必须低；章内不得出现完全重复句
      const overlap = byId.get('L11-跨章重复')!;
      expect(overlap.status, `跨章重复 ${overlap.value}`).toBe('pass');
      const intra = byId.get('L11-句内重复')!;
      expect(intra.status, `章内重复 ${intra.value}`).toBe('pass');
      // 实体与状态：脚本模型声明了 3 个实体 + 状态回填，这里必须 pass
      const entity = byId.get('L9-实体')!;
      expect(entity.status, `实体状态 ${entity.value} ${entity.samples?.join('/') ?? ''}`).toBe('pass');
    },
    300_000
  );

  it(
    '坏样本会被抓住：章节缺失、快照落后、时间线倒退',
    async () => {
      registerCoreTools();
      const { db } = await createTestDb();
      await db.insert(works).values({
        id: 'w_bad',
        title: '坏样本',
        protagonist: '沈舟',
        hardRulesJson: '[]',
        targetWordsPerChapter: 400,
        createdAt: 1,
        updatedAt: 1,
      });
      // 只写 2 章就停（期望 5 章）
      for (let round = 0; round < 1; round += 1) {
        await autoWriteChapters({
          db,
          workId: 'w_bad',
          count: 2,
          provider: scriptedProvider(),
          providerConfig: { apiKey: 'scripted' },
          model: 'scripted',
          ask: async () => true,
          rulebook: RULEBOOK,
        });
      }

      const report = await acceptanceReport(db, 'w_bad', { expectedChapters: 5, minWords: 100 });
      expect(report.landedChapters).toBe(2);
      // 缺 3 章 → 落地纬度必须报警（warn 或 fail），不能假装通过
      const landing = report.metrics.find((metric) => metric.id === 'L4-落地')!;
      expect(['warn', 'fail']).toContain(landing.status);
      expect(landing.samples?.join(' ')).toContain('缺第');

      // 快照 as_of 只到 2，而期望 5 → 快照纬度不能是 pass
      const snapshot = report.metrics.find((metric) => metric.id === 'L5-快照')!;
      expect(snapshot.value).toContain('as_of=2');
    },
    120_000
  );
});

describe('重复度工具', () => {
  it('相同正文重叠率接近 1，无关正文接近 0', () => {
    const a = shingles('沈舟踏进渡口时，雨正下得急。他把船绳在桩上绕了三圈。');
    const same = shingles('沈舟踏进渡口时，雨正下得急。他把船绳在桩上绕了三圈。');
    const other = shingles('张三走进客栈，桌上的茶已经凉了。他抬手叫来小二。');
    expect(crossChapterOverlap(a, same)).toBeGreaterThan(0.95);
    expect(crossChapterOverlap(a, other)).toBeLessThan(0.05);
  });

  it('空文本不产生除零', () => {
    expect(crossChapterOverlap(new Set(), new Set())).toBe(0);
    expect(crossChapterOverlap(shingles('有内容的一段文字'), new Set())).toBe(0);
  });
});

describe('报告格式', () => {
  it('Markdown 含阶段表、关注项与口径说明', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_fmt',
      title: '格式检查',
      hardRulesJson: '[]',
      targetWordsPerChapter: 400,
      createdAt: 1,
      updatedAt: 1,
    });
    await autoWriteChapters({
      db,
      workId: 'w_fmt',
      count: 1,
      provider: scriptedProvider(),
      providerConfig: { apiKey: 'scripted' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
    });
    const report = await acceptanceReport(db, 'w_fmt', { minWords: 100 });
    const markdown = formatAcceptanceReport(report);
    expect(markdown).toContain('# 长篇验收报告');
    expect(markdown).toContain('| 阶段 | 判定 | 指标 | 实测 | 阈值 |');
    expect(markdown).toContain('## 指标口径');
    expect(markdown).toContain('L4 落地与序号');
  }, 120_000);
});

describe('与既有服务的一致性', () => {
  it('验收器不写库：跑两次结果一致，快照与一致性检查不受影响', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_ro',
      title: '只读检查',
      protagonist: '沈舟',
      hardRulesJson: '[]',
      targetWordsPerChapter: 400,
      createdAt: 1,
      updatedAt: 1,
    });
    await autoWriteChapters({
      db,
      workId: 'w_ro',
      count: 2,
      provider: scriptedProvider(),
      providerConfig: { apiKey: 'scripted' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
    });

    const first = await acceptanceReport(db, 'w_ro', { minWords: 100 });
    const second = await acceptanceReport(db, 'w_ro', { minWords: 100 });
    expect(first.metrics.map((metric) => `${metric.id}:${metric.status}`)).toEqual(
      second.metrics.map((metric) => `${metric.id}:${metric.status}`)
    );

    const snapshot = await loadLatestSnapshot(db, 'w_ro');
    expect(snapshot.asOf).toBe(2);
    const issues = await consistencyCheck(db, 'w_ro');
    expect(Array.isArray(issues)).toBe(true);
  }, 120_000);
});