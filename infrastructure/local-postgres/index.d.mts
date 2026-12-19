export interface EmbeddedPostgresHandle {
  url: string;
  port: number;
  stop: () => Promise<void>;
}
export function findFreePort(): Promise<number>;
export function startEmbeddedPostgres(opts: {
  dataDir: string;
  port?: number;
  database?: string;
  persistent?: boolean;
  password?: string;
}): Promise<EmbeddedPostgresHandle>;
