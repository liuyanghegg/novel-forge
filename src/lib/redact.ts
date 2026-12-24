export function redactSecrets(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/g, '[redacted]')
    .replace(/(x-api-key["'\s:]+)[^\s"',}]+/gi, '$1[redacted]');
}