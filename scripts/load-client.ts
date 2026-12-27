// HTTP client of the load test. It remembers the time and the status of every request.
import { sign } from '../apps/api/src/modules/payments/signature.ts';

const REQUEST_LIMIT_MS = 20_000;
const MAX_UNEXPECTED = 20;

export interface SendOptions {
  json?: object;
  token?: string;
  headers?: Record<string, string>;
  /** Expected status codes. 200 by default. */
  expected?: number[];
}

export interface Answer<T> {
  /** 0 if there was no answer. */
  status: number;
  /** The body, or an empty object if it is no JSON. */
  json: T;
  sentAt: number;
}

export interface StreamEvent {
  type: string;
  data: Record<string, unknown>;
}

/** The requests of one kind, such as "accept". */
export interface RequestGroup {
  durationsMs: number[];
  /** The number of answers by status. "none" is a request without an answer. */
  statuses: Map<string, number>;
}

export class LoadClient {
  readonly groups = new Map<string, RequestGroup>();
  /** Descriptions of the first answers that nobody expected. */
  readonly unexpected: string[] = [];
  unexpectedCount = 0;
  readonly baseUrl: string;
  private readonly secret: string;
  private readonly streams = new AbortController();

  constructor(baseUrl: string, secret: string) {
    this.baseUrl = baseUrl;
    this.secret = secret;
  }

  /** Never throws. An answer with another status than the expected ones is noted. */
  async send<T = Record<string, unknown>>(
    group: string,
    path: string,
    { json, token, headers, expected = [200] }: SendOptions = {},
  ): Promise<Answer<T>> {
    const sentAt = performance.now();
    let status = 0;
    let text = '';
    try {
      const response = await fetch(this.baseUrl + path, {
        method: json ? 'POST' : 'GET',
        headers: {
          ...(json && { 'Content-Type': 'application/json' }),
          ...(token && { Authorization: `Bearer ${token}` }),
          ...headers,
        },
        body: json && JSON.stringify(json),
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
      });
      text = await response.text();
      status = response.status;
    } catch (error) {
      text = reasonOf(error);
    }
    this.count(group, status, performance.now() - sentAt);
    if (!expected.includes(status)) this.note(`${group}: ${status || 'no answer'} ${hide(text)}`);
    return { status, json: parse(text) as T, sentAt };
  }

  /** Sends a payment event, signed this many seconds ago. */
  pay(event: object, expected: number[], { secret = this.secret, age = 0 } = {}) {
    const timestamp = Math.floor(Date.now() / 1000) - age;
    const signature = sign(secret, timestamp, Buffer.from(JSON.stringify(event)));
    return this.send<{ error?: { code: string } }>('webhook', '/api/payments/webhook', {
      json: event,
      headers: { 'X-Signature': signature },
      expected,
    });
  }

  /** Calls onEvent for every event until the stream ends. Resolves as soon as the stream is open. */
  async openStream(path: string, token: string, onEvent: (event: StreamEvent) => void) {
    const sentAt = performance.now();
    try {
      const response = await fetch(this.baseUrl + path, {
        headers: { Authorization: `Bearer ${token}` },
        signal: this.streams.signal,
      });
      this.count('open stream', response.status, performance.now() - sentAt);
      if (response.status !== 200 || !response.body) {
        this.note(`open stream: ${response.status} ${hide(await response.text())}`);
        return;
      }
      void this.read(response.body, onEvent);
    } catch (error) {
      this.count('open stream', 0, performance.now() - sentAt);
      this.note(`open stream: ${reasonOf(error)}`);
    }
  }

  closeStreams(): void {
    this.streams.abort();
  }

  note(problem: string): void {
    this.unexpectedCount++;
    if (this.unexpected.length < MAX_UNEXPECTED) this.unexpected.push(problem);
  }

  private async read(body: ReadableStream<Uint8Array>, onEvent: (event: StreamEvent) => void) {
    const decoder = new TextDecoder();
    let rest = '';
    try {
      for await (const bytes of body) {
        const blocks = (rest + decoder.decode(bytes, { stream: true })).split('\n\n');
        rest = blocks.pop()!;
        for (const block of blocks) {
          const type = /^event: ?(.*)$/m.exec(block)?.[1];
          const data = /^data: ?(.*)$/m.exec(block)?.[1];
          if (type && data) onEvent({ type, data: parse(data) as StreamEvent['data'] });
        }
      }
    } catch (error) {
      if (!this.streams.signal.aborted) this.note(`stream: ${reasonOf(error)}`);
    }
  }

  private count(name: string, status: number, durationMs: number): void {
    let group = this.groups.get(name);
    if (!group) this.groups.set(name, (group = { durationsMs: [], statuses: new Map() }));
    group.durationsMs.push(durationMs);
    const key = String(status || 'none');
    group.statuses.set(key, (group.statuses.get(key) ?? 0) + 1);
  }
}

function parse(text: string): unknown {
  try {
    return (JSON.parse(text) as unknown) ?? {};
  } catch {
    return {};
  }
}

/** The start of an answer without access tokens, which start with "eyJ". */
const hide = (text: string) => text.replace(/eyJ[\w.-]+/g, '[token]').slice(0, 200);

/** fetch() only says "fetch failed"; the reason is in the cause. */
export function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { cause } = error;
  if (!(cause instanceof Error)) return error.message;
  return 'code' in cause ? String(cause.code) : cause.message;
}
