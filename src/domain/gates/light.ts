import {
  CHANGES_DELIMITER,
  parseChapterOutput,
  type Changes,
} from '../protocol/changes';
import { countBannedWords, countWords } from '@/lib/text';
import { detectRepeatedSentences } from '@/domain/rules/repetition';

export { countBannedWords, countWords };

export type GateFailure = {
  code: string;
  message: string;
  field?: string;
};

export type ReferenceLookup = {
  entityExists(id: string): Promise<boolean>;
  foreshadowExists(code: string): Promise<boolean>;
};

export type LightGateInput = {
  raw: string;
  chapterId: string;
  targetWords?: number;
  lookup: ReferenceLookup;
  bannedWords?: string[];
  wordTolerance?: { min: number; max: number };
};

export type LightGateResult = {
  passed: boolean;
  content: string;
  changes?: Changes;
  failures: GateFailure[];
  warnings: string[];
  metrics: { words: number; bannedHits: number; bannedSample: string[] };
};

export async function runLightGate(input: LightGateInput): Promise<LightGateResult> {
  const failures: GateFailure[] = [];
  const warnings: string[] = [];
  const parsed = parseChapterOutput(input.raw, input.chapterId);
  warnings.push(...parsed.warnings);

  if (!parsed.ok) {
    return {
      passed: false,
      content: parsed.content,
      failures: [{ code: parsed.error.code, message: parsed.error.message, field: parsed.error.field }],
      warnings,
      metrics: { words: countWords(parsed.content), bannedHits: 0, bannedSample: [] },
    };
  }

  const { changes, content } = parsed;

  const missingEntities: string[] = [];
  for (const update of changes.fact_updates) {
    const exists = await input.lookup.entityExists(update.entity_id);
    if (!exists) missingEntities.push(update.entity_id);
  }
  if (missingEntities.length > 0) {
    failures.push({
      code: 'G005',
      message: `fact_updates 引用了不存在的实体: ${[...new Set(missingEntities)].join(', ')}`,
      field: 'fact_updates',
    });
  }

  const missingConflicts: string[] = [];
  for (const update of changes.conflict_updates) {
    const exists = await input.lookup.entityExists(update.conflict_id);
    if (!exists) missingConflicts.push(update.conflict_id);
  }
  if (missingConflicts.length > 0) {
    failures.push({
      code: 'G005',
      message: `conflict_updates 引用了不存在的实体: ${[...new Set(missingConflicts)].join(', ')}`,
      field: 'conflict_updates',
    });
  }

  const missingForeshadows: string[] = [];
  for (const action of changes.foreshadow_actions) {
    if (action.action === 'setup') continue;
    const exists = await input.lookup.foreshadowExists(action.code);
    if (!exists) missingForeshadows.push(action.code);
  }
  if (missingForeshadows.length > 0) {
    failures.push({
      code: 'G005',
      message: `foreshadow_actions 引用了不存在的伏笔: ${[...new Set(missingForeshadows)].join(', ')}`,
      field: 'foreshadow_actions',
    });
  }

  const tempIds = changes.new_entities.map((entity) => entity.temp_id);
  const duplicatedTempIds = tempIds.filter((id, index) => tempIds.indexOf(id) !== index);
  if (duplicatedTempIds.length > 0) {
    failures.push({
      code: 'G003',
      message: `new_entities 中 temp_id 重复: ${[...new Set(duplicatedTempIds)].join(', ')}`,
      field: 'new_entities',
    });
  }

  const words = countWords(content);
  if (input.targetWords && input.targetWords > 0) {
    const tolerance = input.wordTolerance ?? { min: 0.67, max: 1.33 };
    const lower = Math.floor(input.targetWords * tolerance.min);
    const upper = Math.ceil(input.targetWords * tolerance.max);
    if (words < lower || words > upper) {
      failures.push({
        code: 'G006',
        message: `字数 ${words} 超出区间 [${lower}, ${upper}]`,
        field: 'content',
      });
    }
  }

  const banned = countBannedWords(content, input.bannedWords ?? []);

  const repeated = detectRepeatedSentences(content);
  if (repeated.length > 0) {
    warnings.push(
      `重复句 ${repeated.length} 处，例如「${repeated[0].phrase.slice(0, 18)}」×${repeated[0].count}`
    );
  }

  return {
    passed: failures.length === 0,
    content,
    changes,
    failures,
    warnings,
    metrics: { words, bannedHits: banned.total, bannedSample: banned.sample },
  };
}

export { CHANGES_DELIMITER };