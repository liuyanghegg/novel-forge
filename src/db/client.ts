import { drizzle } from 'drizzle-orm/expo-sqlite';
import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';
import * as schema from './schema';

export const DATABASE_NAME = 'novel-forge.db';

let sqliteInstance: SQLiteDatabase | null = null;

export function getSQLite(): SQLiteDatabase {
  if (!sqliteInstance) {
    sqliteInstance = openDatabaseSync(DATABASE_NAME, { enableChangeListener: true });
  }
  return sqliteInstance;
}

export function getDb() {
  return drizzle(getSQLite(), { schema });
}

export type AppDb = ReturnType<typeof getDb>;