import { TIMER_LIMIT } from './constants/timer-limit.constant';

/**
 * Pause before a repeat after attempt `attempt` (from 1): a random fraction from zero
 * to `backoffMs × 2^(attempt−1)` (full jitter), not above the timer ceiling.
 */
export function retryPauseMs(attempt: number, backoffMs: number, random: () => number): number {
  return Math.min(TIMER_LIMIT.MAX_DELAY_MS, random() * backoffMs * 2 ** (attempt - 1));
}
