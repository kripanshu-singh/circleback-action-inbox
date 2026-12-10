import { Pool, type QueryResultRow } from 'pg';

export interface DbQueryResult<T extends QueryResultRow = QueryResultRow> {
  rows: T[];
  rowCount: number | null;
}

export interface DbClient {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<DbQueryResult<T>>;
  release(): void;
}

export interface DbPool {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<DbQueryResult<T>>;
  connect(): Promise<DbClient>;
  end(): Promise<void>;
}

export function createPool(databaseUrl: string): DbPool {
  return new Pool({
    connectionString: databaseUrl,
  });
}
