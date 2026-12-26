import { createHmac, timingSafeEqual } from 'node:crypto';

// Master plan §15.2. scripts/sign-webhook.ts runs this file without a build. It therefore imports
// nothing from the project, and uses no syntax that needs a real compiler, such as enum.

export interface SignedWebhook {
  secret: string;
  /** The X-Signature header, or undefined without one. */
  header: string | undefined;
  /** The bytes exactly as received. Parsed and written again, the JSON would have other bytes. */
  rawBody: Uint8Array;
  /** Whole Unix seconds. */
  now: number;
  /** How many seconds the timestamp may differ from now, in both directions. */
  tolerance: number;
}

export type SignatureProblem = 'INVALID_SIGNATURE' | 'SIGNATURE_EXPIRED';

/** The text of the X-Signature header. The timestamp is in Unix seconds. */
export function sign(secret: string, timestamp: number, rawBody: Uint8Array): string {
  return `t=${timestamp},v1=${hmac(secret, String(timestamp), rawBody).toString('hex')}`;
}

/** Returns the timestamp of a valid signature, or what is wrong. */
export function verify(webhook: SignedWebhook): number | SignatureProblem {
  const { secret, header, rawBody, now, tolerance } = webhook;
  const parts = parseHeader(header ?? '');
  if (!parts) return 'INVALID_SIGNATURE';

  const timestamp = Number(parts.t);
  if (Math.abs(now - timestamp) > tolerance) return 'SIGNATURE_EXPIRED';

  const expected = hmac(secret, parts.t, rawBody);
  const isValid = parts.signatures.some((signature) => timingSafeEqual(signature, expected));
  return isValid ? timestamp : 'INVALID_SIGNATURE';
}

/** Other names than t and v1 are ignored, so that the provider can add new ones. */
function parseHeader(header: string): { t: string; signatures: Buffer[] } | undefined {
  const parts = header.split(',').map((part) => part.trim());
  const valuesOf = (name: string) =>
    parts.filter((part) => part.startsWith(`${name}=`)).map((part) => part.slice(name.length + 1));

  const [t, ...others] = valuesOf('t');
  // Always 32 bytes, because timingSafeEqual() throws for different lengths.
  const signatures = valuesOf('v1')
    .filter((value) => /^[0-9a-f]{64}$/i.test(value))
    .map((value) => Buffer.from(value, 'hex'));

  if (t === undefined || others.length > 0 || !/^\d{1,12}$/.test(t)) return undefined;
  return signatures.length > 0 ? { t, signatures } : undefined;
}

/** The timestamp is a text, because the sender signed it as it is in the header, also "007". */
function hmac(secret: string, timestamp: string, rawBody: Uint8Array): Buffer {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
}
