// One JSON line per event, like Pronto's logs. Errors keep only name and message.

function clean(fields: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) =>
      value instanceof Error ? [key, { name: value.name, message: value.message }] : [key, value],
    ),
  );
}

export function logInfo(event: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ level: "info", event, ...clean(fields), at: new Date().toISOString() }));
}

export function logWarn(event: string, fields: Record<string, unknown> = {}) {
  console.warn(JSON.stringify({ level: "warn", event, ...clean(fields), at: new Date().toISOString() }));
}
