import { and, desc, eq } from 'drizzle-orm';
import type { RoleName } from '@/agent/roles/roleToolsets';
import type { AppDb } from '@/db/client';
import { promptFiles } from '@/db/schema';
import { CRITIC_PROMPT } from '@/prompts/critic';
import { ASSISTANT_PROMPT } from '@/prompts/assistant';
import { PLANNER_PROMPT } from '@/prompts/planner';
import { POLISHER_PROMPT } from '@/prompts/polisher';
import { STATEKEEPER_PROMPT } from '@/prompts/statekeeper';
import { WRITER_PROMPT } from '@/prompts/writer';

export const BUILTIN_PROMPTS: Record<RoleName, string> = {
  planner: PLANNER_PROMPT,
  writer: WRITER_PROMPT,
  critic: CRITIC_PROMPT,
  polisher: POLISHER_PROMPT,
  statekeeper: STATEKEEPER_PROMPT,
  assistant: ASSISTANT_PROMPT,
};

export type LoadedPrompt = {
  content: string;
  version: number;
  source: 'db' | 'builtin';
};

export async function loadPrompt(db: AppDb, role: RoleName): Promise<LoadedPrompt> {
  const rows = await db
    .select({ content: promptFiles.content, version: promptFiles.version })
    .from(promptFiles)
    .where(and(eq(promptFiles.role, role), eq(promptFiles.isActive, 1)))
    .orderBy(desc(promptFiles.version))
    .limit(1);
  if (rows[0]) return { content: rows[0].content, version: rows[0].version, source: 'db' };
  return { content: BUILTIN_PROMPTS[role], version: 0, source: 'builtin' };
}

export const BUILTIN_PROMPT_VERSION = 25;

// ---- 提示词编辑保护 ----
// 用户可自由改写提示词的自然语言部分，但「输出格式 / 提交契约」整段与占位符
// （如 entity_id、scene_beats、submit_chapter_output 的参数形状、{{...}}）属于
// 程序依赖的硬约束，禁止修改：保存时逐字校验，缺一即拒绝。

const PROTECTED_START: Record<RoleName, RegExp | null> = {
  planner: /^【输出格式】/m,
  writer: /^【提交契约】/m,
  critic: /^【输出格式】/m,
  polisher: /^【输出格式】/m,
  statekeeper: /^【输出格式】/m,
  assistant: /^【输出】/m,
};

/** 取某角色内置提示词里「输出格式 / 提交契约」受保护整段（无则返回空串）。 */
export function protectedBlock(role: RoleName): string {
  const builtin = BUILTIN_PROMPTS[role];
  const startRe = PROTECTED_START[role];
  if (!builtin || !startRe) return '';
  const m = startRe.exec(builtin);
  if (!m || m.index === undefined) return '';
  const start = m.index;
  if (role === 'writer') return builtin.slice(start);
  const afterStart = start + m[0].length;
  const endRe = /^【正反例】/m;
  const rest = builtin.slice(afterStart);
  const em = endRe.exec(rest);
  const end = em && em.index !== undefined ? afterStart + em.index : builtin.length;
  return builtin.slice(start, end);
}

/** 提取提示词里所有占位符：{{...}} 与 ${...}。 */
export function extractPlaceholders(text: string): string[] {
  const out = new Set<string>();
  for (const m of (text || '').matchAll(/\{\{[^}]+\}\}/g)) out.add(m[0]);
  for (const m of (text || '').matchAll(/\$\{[A-Z0-9_]+\}/g)) out.add(m[0]);
  return [...out];
}

/** 校验用户编辑后的提示词是否破坏了受保护内容；返回错误列表（空=通过）。 */
export function validatePromptContent(role: RoleName, content: string): string[] {
  const builtin = BUILTIN_PROMPTS[role];
  if (!builtin) return ['未知流程角色'];
  const errors: string[] = [];
  const block = protectedBlock(role);
  if (block && !content.includes(block)) {
    errors.push('「输出格式 / 提交契约」为受保护内容，必须原样保留，不能修改或删除。');
  }
  for (const ph of extractPlaceholders(builtin)) {
    if (!content.includes(ph)) errors.push(`占位符 ${ph} 不能删除或修改。`);
  }
  return errors;
}

/** 恢复内置提示词：清掉用户版本，重新写入内置版（版本号取 max+1，避免主键冲突）。 */
export async function resetPrompt(db: AppDb, role: RoleName): Promise<void> {
  const rows = await db
    .select({ version: promptFiles.version })
    .from(promptFiles)
    .where(eq(promptFiles.role, role))
    .orderBy(desc(promptFiles.version))
    .limit(1);
  const nextVersion = Math.max((rows[0]?.version ?? 0) + 1, BUILTIN_PROMPT_VERSION);
  await db.update(promptFiles).set({ isActive: 0 }).where(eq(promptFiles.role, role));
  await db.insert(promptFiles).values({
    role,
    version: nextVersion,
    content: BUILTIN_PROMPTS[role],
    isActive: 1,
    updatedAt: Date.now(),
  });
}

/**
 * 升级策略：DB 里的版本低于内置版本时替换为内置新版；
 * 用户改过提示词会产生更高版本号，不会被覆盖。
 */
export async function seedPrompts(db: AppDb): Promise<void> {
  const now = Date.now();
  for (const [role, content] of Object.entries(BUILTIN_PROMPTS)) {
    const rows = await db
      .select({ version: promptFiles.version })
      .from(promptFiles)
      .where(eq(promptFiles.role, role))
      .orderBy(desc(promptFiles.version))
      .limit(1);

    const latest = rows[0];
    if (latest && latest.version >= BUILTIN_PROMPT_VERSION) continue;

    if (latest) {
      await db.update(promptFiles).set({ isActive: 0 }).where(eq(promptFiles.role, role));
    }
    await db.insert(promptFiles).values({
      role,
      version: BUILTIN_PROMPT_VERSION,
      content,
      isActive: 1,
      updatedAt: now,
    });
  }
}

export async function savePrompt(db: AppDb, role: RoleName, content: string): Promise<number> {
  const rows = await db
    .select({ version: promptFiles.version })
    .from(promptFiles)
    .where(eq(promptFiles.role, role))
    .orderBy(desc(promptFiles.version))
    .limit(1);
  const nextVersion = (rows[0]?.version ?? 0) + 1;

  await db.update(promptFiles).set({ isActive: 0 }).where(eq(promptFiles.role, role));
  await db.insert(promptFiles).values({
    role,
    version: nextVersion,
    content,
    isActive: 1,
    updatedAt: Date.now(),
  });
  return nextVersion;
}
