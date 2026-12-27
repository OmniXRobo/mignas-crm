/** One JSON object per line on stdout, for Loki. */
type Level = 'error' | 'warn' | 'info' | 'debug';
const ORDER: Record<Level, number> = { error: 0, warn: 1, info: 2, debug: 3 };

export interface Log {
  error(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  debug(msg: string, fields?: Record<string, unknown>): void;
}

export function createLog(min: Level = 'info', service = 'worker'): Log {
  const write =
    (level: Level) =>
    (msg: string, fields: Record<string, unknown> = {}): void => {
      if (ORDER[level] > ORDER[min]) return;
      const line = JSON.stringify({
        time: new Date().toISOString(),
        level,
        service,
        msg,
        ...fields,
      });
      if (level === 'error') console.error(line);
      else console.log(line);
    };
  return { error: write('error'), warn: write('warn'), info: write('info'), debug: write('debug') };
}
