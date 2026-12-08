/**
 * The single choke point of every output: each occurrence of each secret form becomes `***`, longest first (the
 * whole URL before the password inside it). Empty strings are not secrets (they would match everywhere). A short
 * password garbles the text where it matches: safety over readability.
 *
 * This file is shared verbatim by the packages that ship a CLI (see shared-files.txt).
 */
export function createScrubber(secrets: readonly string[]): (text: string) => string {
  const forms = [...new Set(secrets.filter((secret) => secret !== ''))].sort((a, b) => b.length - a.length);
  return (text) => {
    let result = text;
    for (const form of forms) {
      result = result.split(form).join('***');
    }
    return result;
  };
}
