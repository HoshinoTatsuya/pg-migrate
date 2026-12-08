/**
 * One progress line on stderr: text as is (CI and the kubelet add their own timestamps), or a JSON object
 * `{ts, level, tool, msg}` for log shippers. The message is scrubbed BEFORE it is serialised: `JSON.stringify`
 * escapes `"` and `\`, and a scrubber run over the JSON text would no longer find a password containing them.
 */
export function logLine(
  format: string,
  tool: string,
  level: 'info' | 'warn' | 'error',
  msg: string,
  now: Date,
  scrub: (text: string) => string,
): string {
  const clean = scrub(msg);
  return format === 'json' ? JSON.stringify({ ts: now.toISOString(), level, tool, msg: clean }) : clean;
}
