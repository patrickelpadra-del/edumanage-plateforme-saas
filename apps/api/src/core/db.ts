import pg from 'pg';

// bigint et numeric en nombres (les montants restent très en dessous de 2^53), dates en texte AAAA-MM-JJ, heures en HH:MM.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
pg.types.setTypeParser(pg.types.builtins.TIME, (v) => v.slice(0, 5));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

/** Connexion liée à une transaction et à un établissement. */
export class Db {
  private readonly afterCommitTasks: Array<() => void> = [];
  constructor(
    private readonly client: pg.PoolClient,
    readonly schoolId: string,
  ) {}

  async all<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.client.query(sql, params)).rows as T[];
  }
  async maybe<T = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.all<T>(sql, params))[0];
  }
  async one<T = Row>(sql: string, params: unknown[] = []): Promise<T> {
    const row = await this.maybe<T>(sql, params);
    if (row === undefined) throw new Error('Une ligne était attendue.');
    return row;
  }
  async run(sql: string, params: unknown[] = []): Promise<number> {
    return (await this.client.query(sql, params)).rowCount ?? 0;
  }
  /** Tâche externe (ex. notification push) lancée seulement si la transaction aboutit. */
  afterCommit(task: () => void): void {
    this.afterCommitTasks.push(task);
  }
  flush(): void {
    for (const task of this.afterCommitTasks) task();
  }
}

export class Database {
  readonly pool: pg.Pool;
  constructor(url: string, max: number) {
    this.pool = new pg.Pool({ connectionString: url, max, statement_timeout: 15_000, idle_in_transaction_session_timeout: 20_000 });
    this.pool.on('error', () => undefined); // une connexion inactive coupée est simplement remplacée
  }

  /** Exécute `fn` dans une transaction limitée à un établissement. */
  async tenant<T>(schoolId: string, fn: (db: Db) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const db = new Db(client, schoolId);
    let broken: Error | undefined;
    let result: T;
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.school_id', $1, true)", [schoolId]);
      result = await fn(db);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch((e: Error) => (broken = e));
      throw error;
    } finally {
      client.release(broken);
    }
    db.flush();
    return result;
  }

  /** Requête sans établissement : seules les fonctions d'entrée étroites y répondent. */
  async lookup<T = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.pool.query(sql, params)).rows[0] as T | undefined;
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
