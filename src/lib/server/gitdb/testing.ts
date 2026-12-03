import type { EntityDefinition } from '@getgitops/gitdb';

type Row = Record<string, unknown>;
type Condition = Row | { kind: 'predicate'; test: (row: Row) => boolean };

const matches = (condition: Condition | undefined, row: Row): boolean => {
  if (!condition) return true;
  if (condition.kind === 'predicate' && typeof condition.test === 'function') {
    return (condition as { test: (row: Row) => boolean }).test(row);
  }
  return Object.entries(condition).every(([field, value]) => row[field] === value);
};

/**
 * A GitDB for unit tests that counts what the real one would write. GitDB rewrites the whole table
 * file on every `insert`, and on every `update` / `delete` that matches a row, so those are the
 * "writes" (`writes`, in total and per table); selects and `projectRows` are reads.
 *
 * Covers the subset the code report repositories use: object / predicate `where`, `orderBy`,
 * `limit`, `projectRows`. Rows are copied in and out like the cached client does.
 */
export class InMemoryGitDb {
  tables = new Map<string, Row[]>();
  /** every write in order: `insert code_report_analyses`, `update code_report_analyses`… */
  writeLog: string[] = [];

  /** Number of writes to `table`, or to all the tables. */
  writes(table?: string): number {
    return table
      ? this.writeLog.filter((entry) => entry.endsWith(` ${table}`)).length
      : this.writeLog.length;
  }

  resetWrites() {
    this.writeLog = [];
  }

  /** Rows of a table, without counting a read (for assertions). */
  rows(table: string): Row[] {
    return structuredClone(this.tables.get(table) ?? []);
  }

  seed(table: string, rows: Row[]) {
    this.tables.set(table, structuredClone(rows));
  }

  private table(entity: EntityDefinition): Row[] {
    let rows = this.tables.get(entity.name);
    if (!rows) this.tables.set(entity.name, (rows = []));
    return rows;
  }

  select() {
    const tableOf = (entity: EntityDefinition) => this.table(entity);
    return {
      from(entity: EntityDefinition) {
        let condition: Condition | undefined;
        let order: { field: string; direction: string } | null = null;
        let max = Infinity;
        const query = {
          where(next: Condition) {
            condition = next;
            return query;
          },
          orderBy(field: string, direction = 'asc') {
            order = { field, direction };
            return query;
          },
          limit(count: number) {
            max = count;
            return query;
          },
          then(resolve: (value: { rows: Row[] }) => unknown, reject?: (error: unknown) => unknown) {
            let rows = tableOf(entity).filter((row) => matches(condition, row));
            if (order) {
              const { field, direction } = order;
              rows = [...rows].sort(
                (left, right) =>
                  String(left[field]).localeCompare(String(right[field])) *
                  (direction === 'desc' ? -1 : 1),
              );
            }
            return Promise.resolve({ rows: structuredClone(rows.slice(0, max)) }).then(
              resolve,
              reject,
            );
          },
        };
        return query;
      },
    };
  }

  async projectRows<T>(entity: EntityDefinition, project: (rows: readonly Row[]) => T): Promise<T> {
    return structuredClone(project(this.table(entity)));
  }

  insert(entity: EntityDefinition) {
    let inserted: Row[] = [];
    const run = async () => {
      if (inserted.length === 0)
        throw new Error('insert(...).values(...) requires at least one row');
      const rows = this.table(entity);
      for (const row of inserted) {
        const primary = Object.entries(entity.schema).find(([, field]) => field.primaryKey)?.[0];
        if (primary && rows.some((existing) => existing[primary] === row[primary])) {
          throw new Error(`Duplicate primary key in ${entity.name}`);
        }
      }
      rows.push(...structuredClone(inserted));
      this.writeLog.push(`insert ${entity.name}`);
      return { entity: entity.name, rowCount: inserted.length, rows: [] };
    };
    const query = {
      values(values: Row | Row[]) {
        inserted = (Array.isArray(values) ? values : [values]).map((row) => ({ ...row }));
        return query;
      },
      execute: run,
      then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) =>
        run().then(resolve, reject),
    };
    return query;
  }

  update(entity: EntityDefinition) {
    let values: Row = {};
    let condition: Condition | undefined;
    const run = async () => {
      const rows = this.table(entity);
      let count = 0;
      rows.forEach((row, index) => {
        if (!matches(condition, row)) return;
        rows[index] = { ...row, ...structuredClone(values) };
        count += 1;
      });
      if (count > 0) this.writeLog.push(`update ${entity.name}`);
      return { entity: entity.name, rowCount: count, rows: [] };
    };
    const query = {
      set(next: Row) {
        values = next;
        return query;
      },
      where(next: Condition) {
        condition = next;
        return query;
      },
      execute: run,
      then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) =>
        run().then(resolve, reject),
    };
    return query;
  }

  delete(entity: EntityDefinition) {
    let condition: Condition | undefined;
    const run = async () => {
      const rows = this.table(entity);
      const kept = rows.filter((row) => !matches(condition, row));
      const count = rows.length - kept.length;
      if (count > 0) {
        this.tables.set(entity.name, kept);
        this.writeLog.push(`delete ${entity.name}`);
      }
      return { entity: entity.name, rowCount: count, rows: [] };
    };
    const query = {
      where(next: Condition) {
        condition = next;
        return query;
      },
      execute: run,
      then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) =>
        run().then(resolve, reject),
    };
    return query;
  }
}
