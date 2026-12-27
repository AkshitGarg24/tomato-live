import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { withTimeout } from '../common/with-timeout';
import { REDIS } from './connect-redis';

/** Not settings: only tests replace them. */
@Injectable()
export class ListenerTimes {
  readonly pingEveryMs: number = 15_000;
  readonly answerWithinMs: number = 5_000;
}

export interface Listener {
  /** Gets the JSON of the message. */
  onMessage: (content: unknown) => void;
  /** The connection was lost and is back, with all its channels. Messages can be missing. */
  onBack: () => void;
}

interface Channel {
  listeners: Set<Listener>;
  /** Whether the present connection is subscribed. */
  subscribed: boolean;
  /** Ends when all steps so far have ended. Never fails. */
  steps: Promise<void>;
}

/**
 * The second connection to Redis, which only listens. It opens with the first listener. On its own
 * connection, it can be closed when it is dead, without breaking the commands of all requests.
 */
@Injectable()
export class ChannelListener implements OnApplicationShutdown {
  private readonly logger = new Logger(ChannelListener.name);
  private readonly connection: Redis;
  private readonly channels = new Map<string, Channel>();
  private opening?: Promise<void>;
  private pingTimer?: NodeJS.Timeout;
  private isLost = false;
  /** How often the connection has closed. Tells an old connection from the present one. */
  private closes = 0;

  constructor(
    @Inject(REDIS) redis: Redis,
    private readonly times: ListenerTimes,
  ) {
    // ioredis does not tell when it has subscribed again, so restore() does it.
    this.connection = redis.duplicate({ autoResubscribe: false });
    // Without this, ioredis writes every failed attempt to the console.
    this.connection.on('error', () => undefined);
    this.connection.on('message', (name, text) => this.deliver(name, text));
    this.connection.on('close', () => {
      this.closes++;
      for (const channel of this.channels.values()) channel.subscribed = false;
    });
    this.connection.on('reconnecting', () => {
      if (this.isLost) return;
      this.isLost = true;
      this.logger.warn('redis.listener_lost');
    });
    this.connection.on('ready', () => {
      if (this.isLost) void this.restore();
    });
  }

  /**
   * Resolves when Redis has confirmed the subscription. Messages can arrive a moment earlier. Returns a
   * function that stops the listener: after it, nothing arrives any more. Throws when Redis fails.
   */
  async listen(name: string, { onMessage, onBack }: Listener): Promise<() => void> {
    // A new object, so that the same functions can listen twice.
    const listener = { onMessage, onBack };
    const channel = this.channels.get(name) ?? {
      listeners: new Set(),
      subscribed: false,
      steps: Promise.resolve(),
    };
    this.channels.set(name, channel);
    channel.listeners.add(listener);
    const stop = () => {
      if (!channel.listeners.delete(listener)) return;
      // After a failure, send() opens a new connection, which has no old subscriptions.
      this.adjust(name, channel).catch(() => undefined);
    };

    try {
      await this.open();
      await this.adjust(name, channel);
    } catch (error) {
      stop();
      throw error;
    }
    return stop;
  }

  onApplicationShutdown(): void {
    clearInterval(this.pingTimer);
    this.pingTimer = undefined;
    this.connection.disconnect();
  }

  /** Connects once. After that, ioredis itself connects again. */
  private async open(): Promise<void> {
    if (this.connection.status === 'wait') {
      this.opening = this.connection.connect().finally(() => (this.opening = undefined));
    }
    await this.opening;
  }

  /**
   * Subscribes or unsubscribes, if the listeners need it. For one channel, one step after the other, and
   * each step looks at the listeners when it starts.
   */
  private adjust(name: string, channel: Channel): Promise<void> {
    const step = channel.steps.then(async () => {
      if (channel.listeners.size > 0 && !channel.subscribed) {
        await this.send(() => this.connection.subscribe(name));
        channel.subscribed = true;
        this.pingTimer ??= setInterval(() => void this.ping(), this.times.pingEveryMs);
      } else if (channel.listeners.size === 0 && channel.subscribed) {
        channel.subscribed = false;
        await this.send(() => this.connection.unsubscribe(name));
      }
    });
    channel.steps = step.catch(() => undefined).then(() => this.forgetUnused(name, channel));
    return step;
  }

  private forgetUnused(name: string, channel: Channel): void {
    if (channel.listeners.size > 0 || channel.subscribed) return;
    if (this.channels.get(name) === channel) this.channels.delete(name);
    if (this.channels.size > 0) return;
    clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }

  /** A connection that only receives does not notice that it is dead. */
  private async ping(): Promise<void> {
    if (this.connection.status !== 'ready') return;
    try {
      await this.send(() => this.connection.ping());
    } catch {
      // send() has opened a new connection.
    }
  }

  /**
   * After a failure, nobody knows what Redis has done, so the connection is opened again. Not if it was
   * lost in the meantime: then there is already a new one.
   */
  private async send(command: () => Promise<unknown>): Promise<void> {
    const closes = this.closes;
    try {
      await withTimeout(command(), this.times.answerWithinMs);
    } catch (error) {
      if (this.closes === closes && this.connection.status === 'ready') {
        this.connection.disconnect(true);
      }
      throw error;
    }
  }

  private async restore(): Promise<void> {
    const closes = this.closes;
    try {
      await Promise.all([...this.channels].map(([name, channel]) => this.adjust(name, channel)));
    } catch {
      // The next connection tries it again.
      return;
    }
    if (this.closes !== closes) return;

    this.isLost = false;
    this.logger.log('redis.listener_back');
    for (const [name, { listeners }] of this.channels) {
      this.tell(name, listeners, (listener) => listener.onBack());
    }
  }

  private deliver(name: string, text: string): void {
    const listeners = this.channels.get(name)?.listeners;
    if (!listeners) return;
    this.guard(name, () => {
      const content: unknown = JSON.parse(text);
      this.tell(name, listeners, (listener) => listener.onMessage(content));
    });
  }

  /** Not a listener that another one has just stopped, and not one that has just joined. */
  private tell(name: string, listeners: Set<Listener>, call: (listener: Listener) => void): void {
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) this.guard(name, () => call(listener));
    }
  }

  /** One listener must not stop the others. */
  private guard(channel: string, work: () => void): void {
    try {
      work();
    } catch (error) {
      this.logger.error({ err: error, channel }, 'redis.listener_failed');
    }
  }
}
