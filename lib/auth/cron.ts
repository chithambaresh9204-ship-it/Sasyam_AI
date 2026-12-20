import crypto from 'crypto';

/**
 * Constant-time verification of `x-cron-secret` against `CRON_SECRET`.
 * Fails closed when `CRON_SECRET` is unset or empty.
 */
export function verifyCronSecretConstantTime(
  configuredSecret: string | undefined,
  providedSecret: string | undefined
): boolean {
  const configured = typeof configuredSecret === 'string' ? configuredSecret.trim() : '';
  const provided = typeof providedSecret === 'string' ? providedSecret.trim() : '';
  if (!configured || !provided) return false;

  const expectedBuf = Buffer.from(configured, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');

  if (expectedBuf.length !== providedBuf.length) {
    // Perform a dummy constant-time comparison to avoid length timing leakage.
    const dummy = crypto.createHash('sha256').update(providedBuf).digest();
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }

  const expectedDigest = crypto.createHash('sha256').update(expectedBuf).digest();
  const providedDigest = crypto.createHash('sha256').update(providedBuf).digest();
  return crypto.timingSafeEqual(expectedDigest, providedDigest);
}
