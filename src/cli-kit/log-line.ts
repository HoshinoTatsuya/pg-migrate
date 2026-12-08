/**
 * One progress line on stderr: text as is (CI and the kubelet add their own timestamps), or a JSON object
 * `{ts, level, tool, msg}` for log shippers.
 */
export function logLine(
  format: string,
  tool: string,
  level: 'info' | 'warn' | 'error',
  msg: string,
  now: Date,
): string {
  return format === 'json' ? JSON.stringify({ ts: now.toISOString(), level, tool, msg }) : msg;
}
