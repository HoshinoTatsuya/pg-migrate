/**
 * A statement without the `--` comment lines and empty lines before it (the migration file header among them),
 * for display. The statement itself is untouched, comments inside it included. Only comments: empty.
 */
export function withoutLeadingComments(text: string): string {
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex((line) => line.trim() !== '' && !line.trim().startsWith('--'));
  return first === -1 ? '' : lines.slice(first).join('\n');
}
