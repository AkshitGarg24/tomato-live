// Sends a payment webhook to a running server, and checks that the server answers as it should.
// Usage: npm run sign-webhook -- <URL> --order <id> --amount <rupees> [--forge | --stale | --replay]
// The secret is WEBHOOK_SECRET from the environment, or the public value of the competition brief.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { sign } from '../apps/api/src/modules/payments/signature.ts';

const PUBLIC_SECRET = 'whsec_aiopen_r2_test';
// Longer than the server waits for a busy database, so that its 503 is shown.
const REQUEST_LIMIT_MS = 20_000;
// The server accepts 5 minutes.
const STALE_SECONDS = 600;

const USAGE = `Usage: npm run sign-webhook -- <URL> --order <id> --amount <rupees> [option]
  without an option  a valid payment
  --forge            signed with another secret
  --stale            signed correctly, but 10 minutes ago
  --replay           a valid payment, sent twice`;

type Mode = 'forge' | 'stale' | 'replay';

interface Input {
  url: string;
  orderId: string;
  amount: number;
  mode?: Mode;
}

interface Expected {
  status: number;
  /** The "result" of a success, or the code of an error. */
  outcome: string;
}

const PROCESSED: Expected = { status: 200, outcome: 'processed' };

/** The expected answer to each request. All requests of one run are the same. */
const EXPECTED: Record<Mode | 'valid', Expected[]> = {
  valid: [PROCESSED],
  forge: [{ status: 400, outcome: 'INVALID_SIGNATURE' }],
  stale: [{ status: 400, outcome: 'SIGNATURE_EXPIRED' }],
  replay: [PROCESSED, { status: 409, outcome: 'DUPLICATE_EVENT' }],
};

/** Throws an error with a clear message if an argument is missing or wrong. */
function readInput(): Input {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      order: { type: 'string' },
      amount: { type: 'string' },
      forge: { type: 'boolean' },
      stale: { type: 'boolean' },
      replay: { type: 'boolean' },
    },
  });
  const url = positionals.length === 1 ? parseBaseUrl(positionals[0]!) : undefined;
  if (!url) throw new Error('Exactly one URL is needed, such as https://example.com');
  if (!values.order?.trim()) throw new Error('--order is missing');
  if (!values.amount?.trim()) throw new Error('--amount is missing');
  const amount = Number(values.amount);
  if (!Number.isFinite(amount)) throw new Error('--amount must be a number, such as 426.50');

  const modes = (['forge', 'stale', 'replay'] as const).filter((mode) => values[mode]);
  if (modes.length > 1) throw new Error('Only one of --forge, --stale and --replay is possible');
  return { url, orderId: values.order, amount, mode: modes[0] };
}

/** Only the origin is used, so a final slash in the argument does not matter. */
function parseBaseUrl(text: string): string | undefined {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  return url && ['http:', 'https:'].includes(url.protocol) ? url.origin : undefined;
}

/** Sends the bytes, prints the answer, and returns whether it is the expected one. */
async function send(
  url: string,
  body: Buffer<ArrayBuffer>,
  signature: string,
  expected: Expected,
): Promise<boolean> {
  const response = await fetch(`${url}/api/payments/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Signature': signature },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
  });
  const text = await response.text();
  console.log(`${response.status} ${text}`);

  if (response.status === expected.status && outcomeOf(text) === expected.outcome) return true;
  console.error(`FAILED  Expected ${expected.status} ${expected.outcome}`);
  return false;
}

function outcomeOf(text: string): string | undefined {
  try {
    const answer = JSON.parse(text) as { result?: string; error?: { code?: string } } | null;
    return answer?.error?.code ?? answer?.result;
  } catch {
    return undefined;
  }
}

async function run({ url, orderId, amount, mode }: Input): Promise<boolean> {
  const event = {
    id: `evt_cli_${randomUUID()}`,
    type: 'payment.succeeded',
    data: { order_id: orderId, amount },
  };
  const body = Buffer.from(JSON.stringify(event));
  const secret = process.env.WEBHOOK_SECRET || PUBLIC_SECRET;
  const now = Math.floor(Date.now() / 1000);
  const signature = sign(
    mode === 'forge' ? `not ${secret}` : secret,
    mode === 'stale' ? now - STALE_SECONDS : now,
    body,
  );

  console.log(`Sending ${event.id} to ${url}`);
  let isExpected = true;
  for (const expected of EXPECTED[mode ?? 'valid']) {
    isExpected = (await send(url, body, signature, expected)) && isExpected;
  }
  return isExpected;
}

/** fetch() only says "fetch failed"; the reason is in the cause. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { cause } = error;
  if (!(cause instanceof Error)) return error.message;
  return 'code' in cause ? String(cause.code) : cause.message;
}

let input: Input | undefined;
try {
  input = readInput();
} catch (error) {
  console.error(`${reasonOf(error)}\n\n${USAGE}`);
  process.exitCode = 1;
}

if (input) {
  try {
    if (!(await run(input))) process.exitCode = 1;
  } catch (error) {
    console.error(`No answer: ${reasonOf(error)}`);
    process.exitCode = 1;
  }
}
