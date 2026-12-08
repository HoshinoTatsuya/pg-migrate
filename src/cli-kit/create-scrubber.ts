/**
 * The single output choke point: every occurrence of every secret becomes `***`, longest first (the whole URL
 * before the password inside it). Empty strings are not secrets (they would match everywhere). A short
 * password garbles text that happens to contain it: safety over readability.
 */
export function createScrubber(secrets: readonly string[]): (text: string) => string {
  const ordered = [...new Set(secrets.filter((secret) => secret !== ''))].sort((a, b) => b.length - a.length);
  return (text) => {
    let result = text;
    for (const secret of ordered) {
      result = result.split(secret).join('***');
    }
    return result;
  };
}
