import { and, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import {
  chapterBlueprints,
  chapters,
  entities,
  foreshadows,
  works,
} from '@/db/schema';
import type { GateFailure } from '@/domain/gates/light';
import type { Changes } from '@/domain/protocol/changes';
import { findExistingEntityMatch } from '@/domain/services/entityResolution';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { crossChapterOverlap, shingles } from '@/domain/services/acceptance';
import { detectRepeatedSentences } from '@/domain/rules/repetition';
import { type AntiAiRulebook, scoreAntiAi, topRules } from '@/domain/rules/antiAi';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { countBannedWords, countWords, extractPersonName } from '@/lib/text';

export type ContractEntity = {
  id: string;
  kind: string;
  name: string;
  aliases: string[];
  status: string;
  profile: Record<string, unknown>;
};

export type ContractForeshadow = {
  code: string;
  tier: number;
  status: string;
  age: number;
  note: string;
};

export type GenerationContract = {
  workId: string;
  workTitle: string;
  chapterId: string;
  chapterIdx: number;
  chapterTitle: string;
  goal: string;
  targetWords: number;
  minWords: number;
  maxWords: number;
  povEntityId: string | null;
  protagonistName: string;
  mustAppear: ContractEntity[];
  entities: ContractEntity[];
  foreshadows: ContractForeshadow[];
  timelineDay: number;
  newEntityLimit: number;
  forbidden: string[];
  sceneBeats: { idx: number; beat: string; wordBudget: number }[];
  hardRules: string[];
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toEntity(row: {
  id: string;
  kind: string;
  name: string;
  aliasesJson: string | null;
  status: string | null;
  profileJson: string | null;
}): ContractEntity {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    aliases: parseJson<string[]>(row.aliasesJson, []),
    status: row.status ?? 'active',
    profile: parseJson<Record<string, unknown>>(row.profileJson, {}),
  };
}

function splitWordBudget(targetWords: number, count: number): number[] {
  const safeCount = Math.max(1, count);
  const base = Math.floor(targetWords / safeCount);
  const rest = targetWords - base * safeCount;
  return Array.from({ length: safeCount }, (_, index) => base + (index < rest ? 1 : 0));
}

/**
 * 生成前置契约：把蓝图、事实快照、实体表、伏笔和时间线压成一份可执行清单。
 * 写手在起草前拿到它，提交工具用同一份契约验收，避免先写完再打回。
 */
export async function loadGenerationContract(
  db: AppDb,
  workId: string,
  chapterId: string
): Promise<GenerationContract> {
  const chapterRows = await db
    .select({ idx: chapters.idx, title: chapters.title })
    .from(chapters)
    .where(and(eq(chapters.id, chapterId), eq(chapters.workId, workId)))
    .limit(1);
  const chapter = chapterRows[0];
  if (!chapter) throw new Error(`章节不存在: ${chapterId}`);

  const workRows = await db
    .select({
      title: works.title,
      protagonist: works.protagonist,
      targetWords: works.targetWordsPerChapter,
      hardRulesJson: works.hardRulesJson,
    })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);
  const work = workRows[0];
  if (!work) throw new Error(`作品不存在: ${workId}`);

  const blueprintRows = await db
    .select()
    .from(chapterBlueprints)
    .where(and(eq(chapterBlueprints.chapterId, chapterId), eq(chapterBlueprints.isActive, 1)))
    .orderBy(desc(chapterBlueprints.version))
    .limit(1);
  const blueprint = blueprintRows[0];
  const targetWords = blueprint?.targetWords ?? work.targetWords ?? 3000;

  const entityRows = await db
    .select({
      id: entities.id,
      kind: entities.kind,
      name: entities.name,
      aliasesJson: entities.aliasesJson,
      status: entities.status,
      profileJson: entities.profileJson,
    })
    .from(entities)
    .where(and(eq(entities.workId, workId), eq(entities.isCanonical, 1)));
  const entityList = entityRows.map(toEntity).sort((a, b) => a.id.localeCompare(b.id));
  const entityById = new Map(entityList.map((item) => [item.id, item]));
  const mustAppearIds = parseJson<string[]>(blueprint?.mustAppearJson, []);
  const mustAppear = mustAppearIds
    .map((id) => entityById.get(id))
    .filter((item): item is ContractEntity => Boolean(item));

  const foreshadowRows = await db
    .select({
      code: foreshadows.code,
      tier: foreshadows.tier,
      status: foreshadows.status,
      setupChapterIdx: foreshadows.setupChapterIdx,
      note: foreshadows.note,
    })
    .from(foreshadows)
    .where(eq(foreshadows.workId, workId))
    .limit(100);
  const foreshadowList = foreshadowRows.map((item) => ({
    code: item.code,
    tier: item.tier ?? 2,
    status: item.status,
    age:
      item.setupChapterIdx === null || item.setupChapterIdx === undefined
        ? 0
        : Math.max(0, chapter.idx - item.setupChapterIdx),
    note: item.note ?? '',
  }));

  const snapshot = await loadLatestSnapshot(db, workId);
  const parsedBeats = parseJson<{ idx?: number; beat?: string }[]>(
    blueprint?.sceneBeatsJson,
    []
  ).slice(0, 6);
  const rawBeats =
    parsedBeats.length > 0
      ? parsedBeats
      : [
          { idx: 1, beat: `目标落地：${(blueprint?.goal ?? '本章主线行动').slice(0, 80)}` },
          { idx: 2, beat: '阻力出现，主角被迫作出选择' },
          { idx: 3, beat: '选择带来结果，并留下下一步行动' },
        ];
  const budgets = splitWordBudget(targetWords, Math.max(1, rawBeats.length));
  const sceneBeats = rawBeats.map((beat, index) => ({
    idx: beat.idx ?? index + 1,
    beat: (beat.beat ?? '').trim(),
    wordBudget: budgets[index] ?? Math.floor(targetWords / Math.max(1, rawBeats.length)),
  }));

  const wordLimit = Math.max(5, Math.ceil((targetWords / 1000) * 5));
  return {
    workId,
    workTitle: work.title,
    chapterId,
    chapterIdx: chapter.idx,
    chapterTitle: chapter.title ?? `第${chapter.idx}章`,
    goal: blueprint?.goal ?? '完成本章主线行动',
    targetWords,
    minWords: Math.floor(targetWords * 0.67),
    maxWords: Math.ceil(targetWords * 1.33),
    povEntityId: blueprint?.povEntityId ?? null,
    protagonistName: extractPersonName(work.protagonist) || '',
    mustAppear,
    entities: entityList,
    foreshadows: foreshadowList,
    timelineDay: snapshot.payload.timeline?.day ?? 0,
    newEntityLimit: wordLimit,
    forbidden: parseJson<string[]>(blueprint?.forbiddenJson, []),
    sceneBeats,
    hardRules: parseJson<string[]>(work.hardRulesJson, []),
  };
}

function entityLine(entity: ContractEntity): string {
  const alias = entity.aliases.length > 0 ? `｜别名：${entity.aliases.join('、')}` : '';
  return `- ${entity.id}｜${entity.kind}｜${entity.name}${alias}`;
}

export function formatGenerationContract(contract: GenerationContract): string {
  const mustAppear =
    contract.mustAppear.length > 0
      ? contract.mustAppear.map((item) => `${item.name}（${item.id}）`).join('、')
      : '（未指定）';
  const pov = contract.povEntityId ?? '（未指定）';
  const beats =
    contract.sceneBeats.length > 0
      ? contract.sceneBeats
          .map(
            (beat) =>
              `${beat.idx}. ${beat.beat || '（空节拍）'}｜预算约 ${beat.wordBudget} 字`
          )
          .join('\n')
      : '（未指定，按主线目标拆成 3 段）';
  const openForeshadows = contract.foreshadows.filter(
    (item) => item.status !== 'paid' && item.status !== 'dropped'
  );
  const foreshadowText =
    openForeshadows.length > 0
      ? openForeshadows
          .slice(0, 12)
          .map(
            (item) =>
              `- ${item.code}｜T${item.tier}｜已埋 ${item.age} 章｜${item.note || '沿用原线索'}`
          )
          .join('\n')
      : '（当前没有待收线索）';
  const priority = new Set([
    ...contract.mustAppear.map((item) => item.id),
    ...(contract.povEntityId ? [contract.povEntityId] : []),
  ]);
  const orderedEntities = [
    ...contract.entities.filter((item) => priority.has(item.id)),
    ...contract.entities.filter((item) => !priority.has(item.id)),
  ];
  const entityText = orderedEntities
    .slice(0, 120)
    .map(entityLine)
    .join('\n');
  const hiddenCount = Math.max(0, orderedEntities.length - 120);

  return [
    `章节：第 ${contract.chapterIdx} 章《${contract.chapterTitle}》`,
    `目标：${contract.goal}`,
    `字数：目标 ${contract.targetWords}，允许 ${contract.minWords}–${contract.maxWords}；超过上限按失败处理`,
    `视角：${pov}`,
    `必须出场：${mustAppear}`,
    `故事时间下限：第 ${contract.timelineDay} 天；time_advance.day 只能大于或等于这个值`,
    `新登记实体上限：${contract.newEntityLimit} 个；已有角色优先复用，不按称呼另造档案`,
    `禁止内容：${contract.forbidden.length > 0 ? contract.forbidden.join('、') : '（无额外项）'}`,
    '',
    '场景预算：',
    beats,
    '',
    '可用实体（fact_updates 的 entity_id 必须从这里取；新临时 ID 只能来自 new_entities）：',
    entityText || '（暂无登记实体）',
    hiddenCount > 0 ? `另有 ${hiddenCount} 个旧实体，需要时用 read_entity 按名称查询 ID。` : '',
    '',
    '伏笔动作只允许引用下列 code；回收和放弃必须照抄已有 code：',
    foreshadowText,
    '',
    '事实边界：',
    '- 只有本契约、事实快照和前情摘要里写明的信息才算已发生事实。',
    '- 未写明的历史、关系、金额、身份和能力，本章按新场景处理，不补造旧事件。',
    '- 正文写到人物外貌、性格、欲望、恐惧、缺陷、说话方式、习惯动作或能力边界时，同步写 fact_updates。',
    '- 金额按“初始余额 → 每笔支出 → 当前余额”一次算清；算式与结果必须一致。',
    '- 单章内同一实体同一字段只保留一个最终值，过程写进正文，fact_updates 只交最终值。',
    '',
    '提交前自检：',
    '1. 字数落在允许区间，结尾是完整场景。',
    '2. 所有 fact_updates 的 entity_id 已登记；新实体使用 tmp_ 开头临时 ID。',
    '3. 回收或放弃的伏笔 code 已存在；新埋伏笔不超过 2 条。',
    '4. 时间线只前进或持平，死亡角色只以回忆、转述或遗物出现。',
    '5. 没有章节索引指涉、没有套话、没有连续排比，没有把未发生的事写成前情。',
  ]
    .filter(Boolean)
    .join('\n');
}

function isMemorialMention(content: string, index: number): boolean {
  const around = content.slice(Math.max(0, index - 24), Math.min(content.length, index + 36));
  return /回忆|想起|梦见|梦里|遗物|坟|墓|照片|听说|据说|生前|旧事|往事|转述|遗书/.test(
    around
  );
}

function hasEntityMention(content: string, entity: ContractEntity): boolean {
  return [entity.name, ...entity.aliases].some((name) => name && content.includes(name));
}

export type GenerationDraftCheck = {
  passed: boolean;
  issues: GateFailure[];
  warnings: string[];
  hints: string[];
  metrics: {
    words: number;
    aiFlavorHits: number;
    crossChapterOverlap: number;
    repeatedSentences: number;
    newEntities: number;
  };
};

/**
 * 提交前校验：把原先放在流水线尾部的硬问题前移到生成工具中。
 * 写手收到问题后在同一个回合内改稿，最后一次 accepted 提交才进入流水线。
 */
export function validateGenerationDraft(input: {
  contract: GenerationContract;
  content: string;
  changes: Changes;
  previousContent?: string;
  rulebook?: AntiAiRulebook;
  maxAiFlavorHits?: number;
  bannedWords?: string[];
  /** true：提交工具使用完整契约；false：流水线兜底只拦会造成事实污染的问题。 */
  strict?: boolean;
}): GenerationDraftCheck {
  const issues: GateFailure[] = [];
  const warnings: string[] = [];
  const hints: string[] = [];
  const { contract, content, changes } = input;
  const rulebook = input.rulebook ?? RULEBOOK;
  const strict = input.strict !== false;
  const words = countWords(content);
  const entityById = new Map(contract.entities.map((item) => [item.id, item]));
  const tempIds = new Set(changes.new_entities.map((item) => item.temp_id));
  const allowedIds = new Set([...entityById.keys(), ...tempIds]);

  if (changes.chapter_id !== contract.chapterId) {
    issues.push({
      code: 'G004',
      message: `chapter_id 应为 ${contract.chapterId}，收到 ${changes.chapter_id}`,
      field: 'chapter_id',
    });
  }

  if (strict && (words < contract.minWords || words > contract.maxWords)) {
    issues.push({
      code: 'G006',
      message: `字数 ${words} 不在 ${contract.minWords}–${contract.maxWords} 区间`,
      field: 'content',
    });
    hints.push(
      words < contract.minWords
        ? `还差 ${contract.minWords - words} 字：补具体动作、感官和后果，不补设定说明。`
        : `超出 ${words - contract.maxWords} 字：先删重复解释和无效寒暄，保留场景结果。`
    );
  }

  for (const update of changes.fact_updates) {
    if (!allowedIds.has(update.entity_id)) {
      issues.push({
        code: 'G005',
        message: `fact_updates 引用了未登记实体 ${update.entity_id}`,
        field: 'fact_updates',
      });
    }
  }

  const foreshadowByCode = new Map(contract.foreshadows.map((item) => [item.code, item]));
  let setupCount = 0;
  for (const action of changes.foreshadow_actions) {
    if (action.action === 'setup') {
      setupCount += 1;
      if (foreshadowByCode.has(action.code)) {
        issues.push({
          code: 'G005',
          message: `新埋伏笔 ${action.code} 与已有 code 重复`,
          field: 'foreshadow_actions',
        });
      }
      continue;
    }
    const existed = foreshadowByCode.get(action.code);
    if (!existed) {
      issues.push({
        code: 'G005',
        message: `伏笔动作引用了不存在的 code ${action.code}`,
        field: 'foreshadow_actions',
      });
    } else if (existed.status === 'paid') {
      issues.push({
        code: 'G005',
        message: `伏笔 ${action.code} 已经回收，不能再次回收或放弃`,
        field: 'foreshadow_actions',
      });
    }
  }
  if (setupCount > 2) {
    issues.push({
      code: 'G005',
      message: `新埋伏笔 ${setupCount} 条，单章上限 2 条`,
      field: 'foreshadow_actions',
    });
  }

  if (
    changes.time_advance.day !== undefined &&
    changes.time_advance.day < contract.timelineDay
  ) {
    issues.push({
      code: 'H005',
      message: `时间线倒退：契约下限 day=${contract.timelineDay}，提交值 ${changes.time_advance.day}`,
      field: 'time_advance',
    });
  }

  const newEntities = changes.new_entities;
  if (newEntities.length > contract.newEntityLimit) {
    issues.push({
      code: 'H002',
      message: `新登记实体 ${newEntities.length} 个，超过上限 ${contract.newEntityLimit}`,
      field: 'new_entities',
    });
  }
  for (const entity of newEntities) {
    if (!entity.name) continue;
    const matched = findExistingEntityMatch(
      contract.entities.map((item) => ({
        id: item.id,
        kind: item.kind,
        name: item.name,
        aliasesJson: JSON.stringify(item.aliases),
        profileJson: JSON.stringify(item.profile),
      })),
      { kind: entity.kind, name: entity.name }
    );
    if (matched) {
      issues.push({
        code: 'ENTITY_REUSE',
        message: `新实体「${entity.name}」已登记为 ${matched}，直接引用已有 ID`,
        field: 'new_entities',
      });
    }
  }

  for (const entity of contract.mustAppear) {
    if (!hasEntityMention(content, entity)) {
      warnings.push(`蓝图要求出场但正文未点名：${entity.name}`);
    }
  }

  const pov = contract.povEntityId ? entityById.get(contract.povEntityId) : undefined;
  if (pov) {
    const mentions = [pov.name, ...pov.aliases].reduce(
      (sum, name) => sum + (name ? content.split(name).length - 1 : 0),
      0
    );
    if (mentions <= 1) warnings.push(`视角角色「${pov.name}」只出现 ${mentions} 次，叙事力度偏弱`);
  }

  for (const entity of contract.entities) {
    if (entity.status !== 'dead') continue;
    for (const name of [entity.name, ...entity.aliases]) {
      if (!name) continue;
      let from = 0;
      while (true) {
        const index = content.indexOf(name, from);
        if (index === -1) break;
        if (!isMemorialMention(content, index)) {
          issues.push({
            code: 'H001',
            message: `死亡角色「${entity.name}」以行动性方式出现；改为回忆、转述或遗物`,
            field: entity.id,
          });
          break;
        }
        from = index + name.length;
      }
    }
  }

  if (contract.protagonistName) {
    const protagonist = contract.protagonistName;
    if (!content.includes(protagonist)) {
      const substitute = contract.entities
        .filter((item) => item.kind === 'character' && item.name !== protagonist)
        .map((item) => ({
          name: item.name,
          hits: [item.name, ...item.aliases].reduce(
            (sum, name) => sum + (name ? content.split(name).length - 1 : 0),
            0
          ),
        }))
        .sort((a, b) => b.hits - a.hits)[0];
      if (substitute && substitute.hits >= 3) {
        warnings.push(
          `主角「${protagonist}」未出现，而「${substitute.name}」出现 ${substitute.hits} 次；核对称呼`
        );
      }
    }
  }

  const repeated = detectRepeatedSentences(content);
  if (repeated.length > 0) {
    warnings.push(
      `章内重复句 ${repeated.length} 处，例如「${repeated[0].phrase.slice(0, 18)}」×${repeated[0].count}`
    );
  }

  const overlap = input.previousContent
    ? crossChapterOverlap(shingles(input.previousContent), shingles(content))
    : 0;
  if (strict && overlap > 0.3) {
    issues.push({
      code: 'X001',
      message: `与上一章 8 字窗口重复率 ${(overlap * 100).toFixed(1)}%，超过 30%`,
      field: 'content',
    });
    hints.push('换场景动作、换叙述落点，保留必要承接，删掉与上一章同形的句段。');
  } else if (overlap > 0.12) {
    warnings.push(`与上一章 8 字窗口重复率 ${(overlap * 100).toFixed(1)}%`);
  }

  const aiScore = scoreAntiAi(content, rulebook);
  const aiLimit =
    input.maxAiFlavorHits ?? Math.max(8, Math.ceil((words / 1000) * (rulebook.thresholds?.heavy_max ?? 8)));
  if (strict && aiScore.total > aiLimit) {
    issues.push({
      code: 'H004',
      message: `AI 味命中 ${aiScore.total} 处，超过上限 ${aiLimit}；高频项：${topRules(aiScore.byRule).join(
        '、'
      )}`,
      field: 'content',
    });
    hints.push('把套话换成具体动作、物件和后果；删掉抽象情绪总结。');
  }

  const banned = countBannedWords(content, input.bannedWords ?? []);
  if (strict && banned.total > 0) {
    issues.push({
      code: 'X002',
      message: `命中禁用词 ${banned.total} 处：${banned.sample.join('、')}`,
      field: 'content',
    });
  }

  for (const term of strict ? contract.forbidden : []) {
    if (term && content.includes(term)) {
      issues.push({
        code: 'X003',
        message: `正文出现蓝图禁止内容「${term}」`,
        field: 'content',
      });
    }
  }

  return {
    passed: issues.length === 0,
    issues,
    warnings,
    hints,
    metrics: {
      words,
      aiFlavorHits: aiScore.total,
      crossChapterOverlap: overlap,
      repeatedSentences: repeated.length,
      newEntities: newEntities.length,
    },
  };
}

export function buildGenerationSubmitError(
  check: GenerationDraftCheck
): string {
  const payload = {
    accepted: false,
    code: 'GENERATION_CONTRACT',
    message: '本章未达到生成契约，按 issues 修改后再次调用 submit_chapter_output。',
    issues: check.issues,
    hints: check.hints,
    warnings: check.warnings,
    metrics: check.metrics,
  };
  return JSON.stringify(payload);
}
