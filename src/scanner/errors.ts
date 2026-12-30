export type ScanErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'private-repository'
  | 'ambiguous-ref'
  | 'rate-limited'
  | 'unauthorized'
  | 'network'
  | 'too-large'
  | 'integrity'
  | 'conflict'
  | 'provider-error';

/**
 * An error whose message is safe to print. Messages never include request
 * headers, tokens or response bodies from the provider.
 */
export class ScanError extends Error {
  readonly code: ScanErrorCode;
  /** With `rate-limited`: when to try again, in milliseconds since 1970, if the provider said so. */
  readonly retryAt: number | null;

  constructor(code: ScanErrorCode, message: string, retryAt: number | null = null) {
    super(message);
    this.name = 'ScanError';
    this.code = code;
    this.retryAt = retryAt;
  }
}

export function toSafeError(error: unknown): { code: ScanErrorCode; message: string } {
  if (error instanceof ScanError) return { code: error.code, message: error.message };
  return { code: 'provider-error', message: 'Unexpected scanner failure.' };
}
