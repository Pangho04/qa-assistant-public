/**
 * Canonical structural types for D1 and R2 bindings used across r2-cost modules.
 *
 * All types are minimal structural supertypes: the real Cloudflare D1Database /
 * R2Bucket bindings and MockD1 / MockR2 test doubles both satisfy them without
 * any cast.  Modules that only use a subset of the surface (e.g. only prepare +
 * run, never batch) still accept a D1Like parameter — the extra methods are
 * simply unused, which is fine for structural typing.
 */

/**
 * A single prepared-and-bound D1 statement.  The self-referential bind() return
 * type lets callers chain .bind() before calling .first() / .run() / .all()
 * without losing type information.
 */
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
  all<T>(): Promise<{ results: T[] }>;
}

/**
 * Minimal D1 database binding.  Covers every method used across the ten
 * r2-cost modules (prepare, batch).  Modules that never call batch() simply
 * receive a D1Like and leave that method unused.
 */
export interface D1Like {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<Array<{ meta: { changes: number } }>>;
}

/**
 * Minimal R2 bucket binding.  Union of methods used across backfill, consumer,
 * and cleanup modules.
 */
export interface R2Like {
  delete(key: string): Promise<void>;
  list(opts?: { cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string; size: number }>;
    truncated: boolean;
    cursor?: string;
  }>;
}
