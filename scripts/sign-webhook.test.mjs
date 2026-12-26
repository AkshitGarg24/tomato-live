import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./sign-webhook.ts', import.meta.url));
const PUBLIC_SECRET = 'whsec_aiopen_r2_test';
const PAYMENT = ['--order', 'order-1', '--amount', '426.5'];

const PROCESSED = { status: 200, body: { received: true, result: 'processed' } };
const refusal = (status, code) => ({ status, body: { error: { code } } });
const FORGED = refusal(400, 'INVALID_SIGNATURE');
const EXPIRED = refusal(400, 'SIGNATURE_EXPIRED');
const DUPLICATE = refusal(409, 'DUPLICATE_EVENT');

let server;
let url;
let received;
// The answers of the fake server, one per request.
let answers;

beforeEach(async () => {
  received = [];
  answers = [];
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { method, url: path, headers } = req;
    received.push({ method, path, header: headers['x-signature'], body: Buffer.concat(chunks) });
    const { status, body } = answers.shift();
    res.writeHead(status);
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
afterEach(() => stopServer());

function stopServer() {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}

/** Not spawnSync: it would block this process, and the server above could not answer. */
function run(args, secret) {
  const env = { ...process.env, WEBHOOK_SECRET: secret };
  if (secret === undefined) delete env.WEBHOOK_SECRET;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env });
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, output }));
  });
}

/** The age of a request, and whether its signature is right. Calculated without sign(). */
function inspect({ header, body }, secret = PUBLIC_SECRET) {
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header);
  const expected = createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');
  return { age: Date.now() / 1000 - Number(t), isValid: v1 === expected };
}

test('sends a valid payment with a new event id', async () => {
  const ids = [];
  for (const argument of [url, `${url}/`]) {
    answers = [PROCESSED];
    const { status, output } = await run([argument, ...PAYMENT]);
    assert.equal(status, 0, output);
    assert.match(output, /200 .*processed/);

    const request = received.at(-1);
    assert.equal(`${request.method} ${request.path}`, 'POST /api/payments/webhook');
    const { id, ...event } = JSON.parse(request.body);
    assert.deepEqual(event, {
      type: 'payment.succeeded',
      data: { order_id: 'order-1', amount: 426.5 },
    });
    assert.match(id, /^evt_cli_[0-9a-f-]{36}$/);
    ids.push(id);
    const { age, isValid } = inspect(request);
    assert.ok(isValid);
    assert.ok(age >= 0 && age < 30, `${age} s old`);
  }
  assert.equal(received.length, 2);
  assert.notEqual(ids[0], ids[1]);
});

test('--forge signs with another secret', async () => {
  answers = [FORGED];
  const { status, output } = await run([url, ...PAYMENT, '--forge']);
  assert.equal(status, 0, output);
  const { age, isValid } = inspect(received[0]);
  assert.equal(isValid, false);
  assert.ok(age < 30, `${age} s old`);
});

test('--stale signs correctly, but 10 minutes ago', async () => {
  answers = [EXPIRED];
  const { status, output } = await run([url, ...PAYMENT, '--stale']);
  assert.equal(status, 0, output);
  const { age, isValid } = inspect(received[0]);
  assert.ok(isValid);
  assert.ok(age >= 600 && age < 630, `${age} s old`);
});

test('--replay sends the same bytes and header twice', async () => {
  answers = [PROCESSED, DUPLICATE];
  const { status, output } = await run([url, ...PAYMENT, '--replay']);
  assert.equal(status, 0, output);
  assert.match(output, /200 .*processed[^]*409 .*DUPLICATE_EVENT/);
  assert.equal(received.length, 2);
  assert.deepEqual(received[0], received[1]);
  assert.ok(inspect(received[0]).isValid);
});

test('uses WEBHOOK_SECRET unless it is empty, and never prints it', async () => {
  for (const [secret, used] of [
    ['private-secret', 'private-secret'],
    ['', PUBLIC_SECRET],
  ]) {
    answers = [PROCESSED, FORGED];
    const valid = await run([url, ...PAYMENT], secret);
    assert.equal(valid.status, 0, valid.output);
    assert.ok(inspect(received.at(-1), used).isValid);

    const forged = await run([url, ...PAYMENT, '--forge'], secret);
    assert.equal(forged.status, 0, forged.output);
    assert.equal(inspect(received.at(-1), used).isValid, false);
    assert.ok(!(valid.output + forged.output).includes(used));
  }
});

test('fails when the server answers differently', async () => {
  const ignored = { received: true, result: 'ignored', reason: 'ORDER_NOT_FOUND' };
  for (const [options, given, problem] of [
    [[], [FORGED], /INVALID_SIGNATURE[^]*Expected 200 processed/],
    [[], [{ status: 200, body: ignored }], /ORDER_NOT_FOUND[^]*Expected 200 processed/],
    [[], [{ status: 200, body: '<h1>Hello</h1>' }], /Hello[^]*Expected 200 processed/],
    [['--forge'], [PROCESSED], /Expected 400 INVALID_SIGNATURE/],
    [['--forge'], [EXPIRED], /Expected 400 INVALID_SIGNATURE/],
    [['--stale'], [FORGED], /Expected 400 SIGNATURE_EXPIRED/],
    [['--replay'], [PROCESSED, PROCESSED], /Expected 409 DUPLICATE_EVENT/],
    [['--replay'], [DUPLICATE, DUPLICATE], /Expected 200 processed/],
  ]) {
    answers = [...given];
    const { status, output } = await run([url, ...PAYMENT, ...options]);
    assert.equal(status, 1, output);
    assert.match(output, problem);
    assert.equal(answers.length, 0);
  }
});

test('fails with the reason when nothing answers', async () => {
  await stopServer();
  const { status, output } = await run([url, ...PAYMENT]);
  assert.equal(status, 1);
  assert.match(output, /No answer: ECONNREFUSED/);

  // fetch() refuses this port itself, with a reason that has no code.
  const refused = await run(['http://127.0.0.1:1', ...PAYMENT]);
  assert.equal(refused.status, 1);
  assert.match(refused.output, /No answer: bad port/);
});

test('explains its usage when an argument is missing or wrong', async () => {
  for (const [args, problem] of [
    [PAYMENT, /one URL/],
    [['example.com', ...PAYMENT], /one URL/],
    [['ftp://example.com', ...PAYMENT], /one URL/],
    [[url, url, ...PAYMENT], /one URL/],
    [[url, '--amount', '1'], /--order is missing/],
    [[url, '--order', 'order-1'], /--amount is missing/],
    [[url, '--order', 'order-1', '--amount', 'ten'], /--amount must be a number/],
    [[url, ...PAYMENT, '--forge', '--stale'], /Only one of/],
    [[url, ...PAYMENT, '--fake'], /--fake/],
  ]) {
    const { status, output } = await run(args);
    assert.equal(status, 1);
    assert.match(output, problem);
    assert.match(output, /Usage:/);
  }
  assert.equal(received.length, 0);
});
