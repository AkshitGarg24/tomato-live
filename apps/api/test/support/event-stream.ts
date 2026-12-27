import { get, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { TokenService } from '../../src/modules/auth/token.service';

export interface ReceivedEvent {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

interface StreamOptions {
  lastEventId?: string;
  /** Does not read anything until resume(). */
  paused?: boolean;
}

const WAIT_MS = 10_000;

/** One connection to /track, read as text so that a test sees everything the server sends. */
export class EventStream {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly events: ReceivedEvent[] = [];
  comments = 0;
  isClosed = false;
  /** Whether the response was complete. False after the connection was cut. */
  isComplete = false;
  /** The answer, if it is an error. */
  text = '';
  private rest = '';
  private readonly waiting = new Set<() => void>();

  constructor(
    private readonly response: IncomingMessage,
    paused: boolean,
  ) {
    this.status = response.statusCode!;
    this.headers = response.headers;
    response.setEncoding('utf8');
    if (paused) response.pause();
    else this.resume();
    response.on('error', () => undefined);
    response.on('close', () => {
      this.isClosed = true;
      this.isComplete = response.complete;
      this.waiting.forEach((check) => check());
    });
  }

  get types(): string[] {
    return this.events.map(({ type }) => type);
  }

  resume(): void {
    this.response.on('data', (text: string) => this.read(text));
    this.response.resume();
  }

  of(type: string): ReceivedEvent[] {
    return this.events.filter((event) => event.type === type);
  }

  /** Waits until the condition is true. */
  until(condition: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (!condition()) return;
        clearTimeout(timer);
        this.waiting.delete(check);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.delete(check);
        reject(new Error(`Waited too long. Received: ${JSON.stringify(this.events)}`));
      }, WAIT_MS);
      this.waiting.add(check);
      check();
    });
  }

  /** The nth event of this type, also if it has already arrived. */
  async next(type: string, count = 1): Promise<ReceivedEvent> {
    await this.until(() => this.of(type).length >= count);
    return this.of(type)[count - 1]!;
  }

  closed(): Promise<void> {
    return this.until(() => this.isClosed);
  }

  /** The client leaves. */
  leave(): void {
    this.response.destroy();
  }

  private read(text: string): void {
    this.text += text;
    this.rest += text;
    const blocks = this.rest.split('\n\n');
    this.rest = blocks.pop()!;
    for (const block of blocks) this.parse(block);
    this.waiting.forEach((check) => check());
  }

  private parse(block: string): void {
    const fields = Object.fromEntries(
      block
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const colon = line.indexOf(': ');
          return [line.slice(0, colon), line.slice(colon + 2)];
        }),
    ) as Record<string, string>;
    if ('' in fields) this.comments++;
    if (fields.data === undefined) return;
    this.events.push({
      id: fields.id!,
      type: fields.event!,
      data: JSON.parse(fields.data) as Record<string, unknown>,
    });
  }
}

export const bearerOf = (app: NestExpressApplication, user: AuthUser) =>
  `Bearer ${app.get(TokenService).issue(user).token}`;

export const trackUrl = (app: NestExpressApplication, orderId: string) =>
  `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/orders/${orderId}/track`;

/** Sends the request. The app must listen on a port. Resolves with the headers of the answer. */
export function requestStream(
  url: string,
  headers: Record<string, string>,
  paused = false,
): { opened: Promise<EventStream>; abort: () => void } {
  const sent = get(url, { headers, agent: false });
  const opened = new Promise<EventStream>((resolve, reject) => {
    sent.on('response', (response) => resolve(new EventStream(response, paused)));
    sent.on('error', reject);
  });
  return { opened, abort: () => sent.destroy() };
}

export function openStream(
  app: NestExpressApplication,
  user: AuthUser,
  orderId: string,
  { lastEventId, paused }: StreamOptions = {},
): Promise<EventStream> {
  const headers = {
    Authorization: bearerOf(app, user),
    ...(lastEventId !== undefined && { 'Last-Event-ID': lastEventId }),
  };
  return requestStream(trackUrl(app, orderId), headers, paused).opened;
}
