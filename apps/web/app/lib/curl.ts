/** Quotes a value for a POSIX shell: wrap in single quotes and close/escape/reopen around every single quote. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Route paths may contain {param} segments. They match any value at runtime, so use a sample value in copied URLs. */
export function withSampleValues(path: string): string {
  return path.replace(/\{[^/]*\}/g, 'sample');
}

export function routeUrl(origin: string, key: string, path: string): string {
  return `${origin}/m/${key}${withSampleValues(path)}`;
}

/** A ready-to-run command for one route. It never contains the management token. */
export function curlCommand(method: string, url: string): string {
  return `curl -X ${method} ${shellQuote(url)}`;
}
