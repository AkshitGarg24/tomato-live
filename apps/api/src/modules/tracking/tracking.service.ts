import { BeforeApplicationShutdown, Injectable, type MessageEvent } from '@nestjs/common';
import type { Response } from 'express';
import { EMPTY, type Observable } from 'rxjs';
import type { AuthUser } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app.exception';
import { withTimeout } from '../../common/with-timeout';
import { isReadUnavailable } from '../../database/unavailable';
import { ChannelListener } from '../../redis/channel-listener';
import { orderChannel } from '../../redis/channels';
import { type LatestPosition, LocationService } from '../location/location.service';
import { type FoundOrder, orderNotFound, OrdersService } from '../orders/orders.service';
import type { OrderRows } from '../orders/to-order-dto';
import { OrderStream } from './order-stream';
import { TrackingTimes } from './tracking-times';

export interface TrackingClient {
  lastEventId?: number;
  response: Response;
  /** Aborted when the client has left. */
  signal: AbortSignal;
}

// So the other database connections stay free for all other requests.
const MAX_READS = 3;
const POSITION_LIMIT_MS = 1_000;
const NOT_AVAILABLE = 'Live tracking is not available right now. You can try again.';
// For the last events of a stream to reach a client that may not read them.
const CLOSE_LIMIT_MS = 1_000;

/** Opens the streams of this process and ends them at shutdown. */
@Injectable()
export class TrackingService implements BeforeApplicationShutdown {
  private readonly streams = new Set<OrderStream>();
  /** Connections whose stream has ended. */
  private readonly closing = new Set<Promise<void>>();
  private readonly waitingReads: (() => void)[] = [];
  private reads = 0;
  private readonly shutdown = new AbortController();

  constructor(
    private readonly listener: ChannelListener,
    private readonly orders: OrdersService,
    private readonly location: LocationService,
    private readonly times: TrackingTimes,
  ) {}

  get openStreams(): number {
    return this.streams.size;
  }

  /**
   * Everything that can fail happens before this returns, because Nest then sends the headers. It
   * listens before it reads: a change in between is either in the data or causes a signal.
   */
  async open(
    user: AuthUser,
    orderId: string,
    { lastEventId, response, signal }: TrackingClient,
  ): Promise<Observable<MessageEvent>> {
    this.refuseDuringShutdown();
    let stopListening: () => void = () => undefined;
    const stream = new OrderStream({
      orderId,
      lastEventId,
      times: this.times,
      read: () => this.read(user, orderId, signal),
      readPosition: (rows) => this.positionFor(rows),
      onEnd: () => this.closeAfterLastEvent(response),
      onStop: () => {
        this.streams.delete(stream);
        stopListening();
      },
      cut: () => response.destroy(),
    });
    stopListening = await this.listen(orderId, stream);

    try {
      const turnLimit = AbortSignal.timeout(this.times.turnWithinMs);
      const giveUp = AbortSignal.any([signal, this.shutdown.signal, turnLimit]);
      const first = await this.read(user, orderId, giveUp).catch((error: unknown) => {
        throw isReadUnavailable(error) ? unavailable(NOT_AVAILABLE, error) : error;
      });
      if (!first) throw orderNotFound();
      // Without a position, the client would believe that none is known.
      const position = await this.positionFor(first.rows).catch((error: unknown) => {
        throw unavailable(NOT_AVAILABLE, error);
      });
      this.refuseDuringShutdown();
      // Nest never subscribes when the client has already left.
      if (signal.aborted) {
        stream.stop();
        return EMPTY;
      }
      signal.addEventListener('abort', () => stream.stop(), { once: true });
      this.streams.add(stream);
      return stream.start(first, position);
    } catch (error) {
      stream.stop();
      throw error;
    }
  }

  /** Before the HTTP server closes, because it would wait for the streams. The clients connect again. */
  async beforeApplicationShutdown(): Promise<void> {
    this.shutdown.abort();
    for (const stream of [...this.streams]) stream.end();
    await Promise.all(this.closing);
  }

  private refuseDuringShutdown(): void {
    if (this.shutdown.signal.aborted) throw unavailable('The server is restarting. Connect again.');
  }

  private async listen(orderId: string, stream: OrderStream): Promise<() => void> {
    try {
      return await this.listener.listen(orderChannel(orderId), {
        // Only positions are sent on. Any other message is a signal: the events come from Postgres, in
        // the right order.
        onMessage: (content) => {
          const position = toPosition(content);
          if (position) stream.move(position);
          else stream.signal();
        },
        onBack: () => stream.checkSoon(),
      });
    } catch (error) {
      throw unavailable(NOT_AVAILABLE, error);
    }
  }

  /** At most MAX_READS at a time. The others wait for their turn. */
  private async read(
    user: AuthUser,
    orderId: string,
    giveUp: AbortSignal,
  ): Promise<FoundOrder | undefined> {
    await this.waitForTurn(giveUp);
    try {
      return await this.orders.findVisible(user, orderId);
    } finally {
      const next = this.waitingReads.shift();
      if (next) next();
      else this.reads--;
    }
  }

  /** Throws when the signal comes first, so that nobody reads for a client that has left. */
  private async waitForTurn(giveUp: AbortSignal): Promise<void> {
    if (this.reads < MAX_READS) {
      this.reads++;
      return;
    }
    if (giveUp.aborted) throw unavailable(NOT_AVAILABLE, giveUp.reason);
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        giveUp.removeEventListener('abort', leave);
        resolve();
      };
      const leave = () => {
        this.waitingReads.splice(this.waitingReads.indexOf(start), 1);
        reject(unavailable(NOT_AVAILABLE, giveUp.reason));
      };
      this.waitingReads.push(start);
      giveUp.addEventListener('abort', leave, { once: true });
    });
  }

  /** Not for an order that has ended: nobody may follow a rider later. */
  private async positionFor({ order }: OrderRows): Promise<LatestPosition | undefined> {
    const { riderId, status } = order;
    if (!riderId || status === 'DELIVERED' || status === 'CANCELLED') return undefined;
    const positions = this.location.latestPositions([riderId]);
    return (await withTimeout(positions, POSITION_LIMIT_MS)).get(riderId);
  }

  /**
   * An ended response leaves its connection open for a next request, which would delay the shutdown
   * by seconds.
   */
  private closeAfterLastEvent(response: Response): void {
    const { socket } = response;
    if (!socket || socket.destroyed) return;
    const closed = new Promise<void>((resolve) => {
      const timer = setTimeout(() => socket.destroy(), CLOSE_LIMIT_MS);
      socket.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      response.once('finish', () => socket.end(() => socket.destroy()));
    });
    this.closing.add(closed);
    void closed.then(() => this.closing.delete(closed));
  }
}

/** The position in a message of LocationService, or nothing for any other message. */
function toPosition(content: unknown): LatestPosition | undefined {
  const message = content as (Omit<LatestPosition, 'at'> & { type?: string; at: string }) | null;
  if (message?.type !== 'location') return undefined;
  const { lat, lng, heading, speed, at } = message;
  return { lat, lng, heading, speed, at: new Date(at) };
}

function unavailable(message: string, cause?: unknown): AppException {
  const exception = new AppException('SERVICE_UNAVAILABLE', message);
  // Only for the log.
  exception.cause = cause;
  return exception;
}
