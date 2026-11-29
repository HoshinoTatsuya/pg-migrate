/**
 * Wait until the condition becomes true (polling), but no longer than `limitMs`: if the condition
 * did not happen, a refusal with a text, not a jest timeout without a reason.
 */
export const waitUntil = async (
  what: string,
  check: () => Promise<boolean>,
  limitMs = 10_000,
): Promise<void> => {
  const attempts = Math.ceil(limitMs / 20);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`gave up waiting: ${what}`);
};
