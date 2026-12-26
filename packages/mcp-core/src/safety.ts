/**
 * Safety rules every connector call goes through, whichever system it targets.
 *
 * Writes (sending mail, reconciling, creating records) are never retried
 * automatically: a timeout does not prove the write failed, and a retry could
 * apply it twice (e.g. send the same statement email again). Reads may retry.
 */
export type CallKind = "read" | "write";

export interface RetryPolicy {
  attempts: number;
  backoffMs: number;
}

export const READ_RETRY: RetryPolicy = { attempts: 3, backoffMs: 300 };
export const WRITE_RETRY: RetryPolicy = { attempts: 1, backoffMs: 0 };

export function retryPolicyFor(kind: CallKind): RetryPolicy {
  return kind === "read" ? READ_RETRY : WRITE_RETRY;
}

export async function withRetry<T>(
  kind: CallKind,
  fn: () => Promise<T>,
  policy: RetryPolicy = retryPolicyFor(kind),
): Promise<T> {
  const attempts = kind === "write" ? 1 : policy.attempts;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        await new Promise((r) => setTimeout(r, policy.backoffMs * attempt));
      }
    }
  }
  throw lastError;
}
