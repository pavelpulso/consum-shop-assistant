import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Row, SqlRunner, SqlValue } from './sql.ts';

export function nodeSqlite(path = ':memory:'): SqlRunner {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  return {
    query: <T extends Row>(sql: string, ...params: SqlValue[]) => db.prepare(sql).all(...params) as T[],
    script: (sql: string) => db.exec(sql),
  };
}
