export type Logger = ReturnType<typeof createLogger>;

/** Structured JSON logs tagged with the service name, so lines from all services can be grepped together. */
export function createLogger(service: string, enabled = process.env.NODE_ENV !== 'test') {
  const write = (level: string, msg: string, fields: Record<string, unknown> = {}) => {
    if (!enabled) return;
    console.log(JSON.stringify({ ts: new Date().toISOString(), level, service, msg, ...fields }));
  };
  return {
    info: (msg: string, fields?: Record<string, unknown>) => write('info', msg, fields),
    warn: (msg: string, fields?: Record<string, unknown>) => write('warn', msg, fields),
    error: (msg: string, fields?: Record<string, unknown>) => write('error', msg, fields),
  };
}
