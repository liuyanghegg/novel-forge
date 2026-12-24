import { desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { providers } from '@/db/schema';
import type { ProviderKind } from '@/agent/providers/types';

export type ProviderRow = typeof providers.$inferSelect;

export type SaveProviderInput = {
  id?: string;
  name: string;
  kind: ProviderKind;
  baseUrl?: string;
  model: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  /** 角色覆盖模型，如 { writer: '你的模型名' }；缺省角色用主模型。 */
  roleModels?: Record<string, string>;
};

export async function getActiveProvider(db: AppDb): Promise<ProviderRow | null> {
  const rows = await db
    .select()
    .from(providers)
    .where(eq(providers.isActive, 1))
    .orderBy(desc(providers.updatedAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function listProviders(db: AppDb): Promise<ProviderRow[]> {
  return db.select().from(providers).orderBy(desc(providers.updatedAt));
}

export async function saveActiveProvider(db: AppDb, input: SaveProviderInput): Promise<string> {
  const now = Date.now();
  const id = input.id ?? newId('prov');

  await db.transaction(async (tx) => {
    await tx.update(providers).set({ isActive: 0 }).where(eq(providers.isActive, 1));
    await tx
      .insert(providers)
      .values({
        id,
        name: input.name,
        kind: input.kind,
        baseUrl: input.baseUrl ?? null,
        model: input.model,
        contextWindow: input.contextWindow ?? null,
        maxOutputTokens: input.maxOutputTokens ?? null,
        roleModelsJson: input.roleModels ? JSON.stringify(input.roleModels) : null,
        isActive: 1,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: providers.id,
        set: {
          name: input.name,
          kind: input.kind,
          baseUrl: input.baseUrl ?? null,
          model: input.model,
          contextWindow: input.contextWindow ?? null,
          maxOutputTokens: input.maxOutputTokens ?? null,
          roleModelsJson: input.roleModels ? JSON.stringify(input.roleModels) : null,
          isActive: 1,
          updatedAt: now,
        },
      });
  });

  return id;
}
