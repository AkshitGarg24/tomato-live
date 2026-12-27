import { Logger, type MessageEvent } from '@nestjs/common';
import { Observable, type Subscriber } from 'rxjs';
import type { LatestPosition } from '../location/location.service';
import type { FoundOrder } from '../orders/orders.service';
import { etaFactsOf, type OrderRows, riderOf, toEtaDto, toOrderDto } from '../orders/to-order-dto';
import { etaOf } from './eta';
import { toTrackingEvent } from './tracking-events';
import type { EndEventDto, EtaEventDto, SnapshotEventDto } from './tracking.dto';

export interface StreamSource {
  orderId: string;
  /** The last event that the client has received on an earlier connection. */
  lastEventId?: number;
  heartbeatMs: number;
  /** Returns nothing if the user may no longer see the order. */
  read: () => Promise<FoundOrder | undefined>;
  /** The server ends the stream. Comes before onStop. */
  onEnd: () => void;
  /** The stream is over, whoever ended it. Called once. */
  onStop: () => void;
  /** Closes the connection at once, so that the client connects again. */
  cut: () => void;
}

/** One open stream: what it has already sent, and what it sends next. */
export class OrderStream {
  private readonly logger = new Logger(OrderStream.name);
  private subscriber?: Subscriber<MessageEvent>;
  private heartbeat?: NodeJS.Timeout;
  private position?: LatestPosition;
  /** The id of the newest event of the timeline that the client knows. */
  private lastId = 0;
  private isSignalled = false;
  private isReading = false;
  private isOver = false;

  constructor(private readonly source: StreamSource) {}

  /** What Nest sends to the client. Until Nest subscribes, signals wait. */
  start(first: FoundOrder, position: LatestPosition | undefined): Observable<MessageEvent> {
    this.position = position;
    return new Observable((subscriber) => {
      this.subscriber = subscriber;
      // The shutdown can come first.
      if (this.isOver) return subscriber.complete();
      this.guard(() => this.sendFirst(first));
      if (this.isSignalled) this.signal();
      return () => this.stop();
    });
  }

  /** Something may have changed: reads the order and sends what is new. */
  signal(): void {
    this.isSignalled = true;
    if (this.subscriber && !this.isReading && !this.isOver) void this.readNew();
  }

  /** The server ends the stream, after everything that was already sent. */
  end(): void {
    if (this.isOver) return;
    this.source.onEnd();
    this.stop();
    this.subscriber?.complete();
  }

  /** Also when the client has left. */
  stop(): void {
    if (this.isOver) return;
    this.isOver = true;
    clearInterval(this.heartbeat);
    this.source.onStop();
  }

  private sendFirst({ rows, now }: FoundOrder): void {
    const { orderId, lastEventId, heartbeatMs } = this.source;
    const newestId = rows.events.at(-1)?.id ?? 0;
    if (lastEventId !== undefined && lastEventId <= newestId) this.sendEvents(rows, lastEventId);
    this.lastId = newestId;

    const { position } = this;
    const snapshot: SnapshotEventDto = {
      order_id: orderId,
      ...toOrderDto(rows, now, position),
      rider_location: position
        ? {
            lat: position.lat,
            lng: position.lng,
            heading: position.heading,
            at: position.at.toISOString(),
          }
        : null,
    };
    this.send('snapshot', snapshot);
    if (this.endIfOver(rows)) return;
    // Sending can already have stopped the stream, and nothing would clear the timer.
    if (this.isOver) return;
    this.heartbeat = setInterval(() => this.subscriber?.next({ comment: 'ping' }), heartbeatMs);
  }

  /** One reading at a time. All signals during a reading together cause one more. */
  private async readNew(): Promise<void> {
    this.isReading = true;
    while (this.isSignalled && !this.isOver) {
      this.isSignalled = false;
      try {
        const found = await this.source.read();
        this.guard(() => this.sendNew(found));
      } catch (error) {
        if (this.isOver) break;
        // The next signal reads again from the same id, so nothing is lost.
        this.logger.warn({ err: error, order_id: this.source.orderId }, 'tracking.read_failed');
      }
    }
    this.isReading = false;
  }

  private sendNew(found: FoundOrder | undefined): void {
    if (this.isOver) return;
    if (!found) return this.end();

    const { rows, now } = found;
    const sent = this.sendEvents(rows, this.lastId);
    if (this.endIfOver(rows)) return;
    if (!sent.has('status') && !sent.has('assignment')) return;
    const eta = etaOf(etaFactsOf(rows), this.position, now);
    if (!eta) return;
    const data: EtaEventDto = {
      order_id: this.source.orderId,
      eta: toEtaDto(eta),
      at: now.toISOString(),
    };
    this.send('eta', data);
  }

  /** Sends the events of the timeline after this id, oldest first. Returns their types. */
  private sendEvents(rows: OrderRows, afterId: number): Set<string | undefined> {
    const rider = riderOf(rows);
    const types = new Set<string | undefined>();
    for (const row of rows.events) {
      if (row.id <= afterId) continue;
      const event = toTrackingEvent(this.source.orderId, row, rider);
      this.lastId = row.id;
      if (!event) continue;
      types.add(event.type);
      this.subscriber?.next(event);
    }
    return types;
  }

  private endIfOver({ order }: OrderRows): boolean {
    const { id, status, deliveredAt, cancelledAt, updatedAt } = order;
    if (status !== 'DELIVERED' && status !== 'CANCELLED') return false;
    const endedAt = deliveredAt ?? cancelledAt ?? updatedAt;
    const data: EndEventDto = { order_id: id, status, at: endedAt.toISOString() };
    this.send('end', data);
    this.end();
    return true;
  }

  /** For events that are not in the timeline. They repeat the last id, because Nest would invent one. */
  private send(type: string, data: object): void {
    this.subscriber?.next({ id: String(this.lastId), type, data });
  }

  /** No error may reach Nest: it would send an event with an id of its own. */
  private guard(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.logger.error({ err: error, order_id: this.source.orderId }, 'tracking.stream_failed');
      this.stop();
      this.source.cut();
    }
  }
}
