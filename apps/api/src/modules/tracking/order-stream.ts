import { Logger, type MessageEvent } from '@nestjs/common';
import { Observable, type Subscriber } from 'rxjs';
import type { LatestPosition } from '../location/location.service';
import type { FoundOrder } from '../orders/orders.service';
import { etaFactsOf, type OrderRows, riderOf, toEtaDto, toOrderDto } from '../orders/to-order-dto';
import { type Eta, type EtaFacts, etaOf, smooth } from './eta';
import { toTrackingEvent } from './tracking-events';
import type {
  EndEventDto,
  EtaEventDto,
  LocationEventDto,
  RiderLocationDto,
  SnapshotEventDto,
} from './tracking.dto';
import type { TrackingTimes } from './tracking-times';

// The check shows an arrival that has moved by this or more.
const MOVED_SECONDS = 30;

export interface StreamSource {
  orderId: string;
  /** The last event that the client has received on an earlier connection. */
  lastEventId?: number;
  times: TrackingTimes;
  /** Returns nothing if the user may no longer see the order. */
  read: () => Promise<FoundOrder | undefined>;
  /** The latest position of the rider, if there is one. */
  readPosition: (rows: OrderRows) => Promise<LatestPosition | undefined>;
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
  private checkTimer?: NodeJS.Timeout;
  private backTimer?: NodeJS.Timeout;
  /** The order as of the last reading. A ping needs no query. */
  private facts?: EtaFacts;
  /** The newest position that the client knows. */
  private position?: LatestPosition;
  /** The newest position that came before the stream knew the rider. */
  private waiting?: LatestPosition;
  /** What the client sees as the ETA. */
  private shown?: Eta;
  /** A status or an assignment was sent, but not yet the ETA that follows from it. */
  private isEtaDue = false;
  private isCheckDue = false;
  private hasMovedSinceCheck = false;
  /** The id of the newest event of the timeline that the client knows. */
  private lastId = 0;
  private isSignalled = false;
  private isReading = false;
  private isOver = false;

  constructor(private readonly source: StreamSource) {}

  /** What Nest sends to the client. Until Nest subscribes, signals wait. */
  start(first: FoundOrder, position: LatestPosition | undefined): Observable<MessageEvent> {
    return new Observable((subscriber) => {
      this.subscriber = subscriber;
      // The shutdown can come first.
      if (this.isOver) return subscriber.complete();
      this.guard(() => this.sendFirst(first, position));
      const { waiting } = this;
      this.waiting = undefined;
      if (waiting) this.move(waiting);
      if (this.isSignalled) this.signal();
      return () => this.stop();
    });
  }

  /** Something may have changed: reads the order and sends what is new. */
  signal(): void {
    this.isSignalled = true;
    if (this.subscriber && !this.isReading && !this.isOver) void this.readNew();
  }

  /** The rider has sent a ping. Without a query, once the stream knows that there is a rider. */
  move(position: LatestPosition): void {
    if (this.isOver) return;
    if (this.subscriber && this.facts?.hasRider) {
      this.guard(() => this.sendLocation(position, position.at));
      return;
    }
    // The assignment must come first.
    this.waiting = newerOf(this.waiting, position);
    // Before that, the snapshot may already show the rider. start() looks at the position again.
    if (this.subscriber) this.signal();
  }

  /** Messages were possibly lost. Not at once, because all streams of the process do this together. */
  checkSoon(): void {
    if (this.isOver) return;
    clearTimeout(this.backTimer);
    this.backTimer = setTimeout(() => this.check(), Math.random() * this.source.times.backWithinMs);
  }

  /** Finds everything whose message was lost, and an arrival that moves because nothing happens. */
  private check(): void {
    this.isCheckDue = true;
    this.signal();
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
    // Also stops an interval.
    clearTimeout(this.checkTimer);
    clearTimeout(this.backTimer);
    this.source.onStop();
  }

  private sendFirst({ rows, now }: FoundOrder, position: LatestPosition | undefined): void {
    const { orderId, lastEventId, times } = this.source;
    const newestId = rows.events.at(-1)?.id ?? 0;
    if (lastEventId !== undefined && lastEventId <= newestId) this.sendEvents(rows, lastEventId);
    this.lastId = newestId;

    this.facts = etaFactsOf(rows);
    this.position = position;
    this.shown = etaOf(this.facts, position, now) ?? undefined;
    // The snapshot has the ETA.
    this.isEtaDue = false;
    const snapshot: SnapshotEventDto = {
      order_id: orderId,
      ...toOrderDto(rows, now, position),
      rider_location: position ? toLocationDto(position) : null,
    };
    this.send('snapshot', snapshot);
    if (this.endIfOver(rows)) return;
    // Sending can already have stopped the stream, and nothing would clear the timer.
    if (this.isOver) return;
    this.heartbeat = setInterval(
      () => this.subscriber?.next({ comment: 'ping' }),
      times.heartbeatMs,
    );
    // At a random time, so that streams which opened together do not read together.
    this.checkTimer = setTimeout(() => {
      this.checkTimer = setInterval(() => this.check(), times.checkEveryMs);
      this.check();
    }, Math.random() * times.checkEveryMs);
  }

  /** One reading at a time. All signals during a reading together cause one more. */
  private async readNew(): Promise<void> {
    this.isReading = true;
    while (this.isSignalled && !this.isOver) {
      this.isSignalled = false;
      const isCheck = this.isCheckDue;
      this.isCheckDue = false;
      // The next signal reads again from the same id, so nothing is lost.
      const answer = await this.orLog(async () => ({ found: await this.source.read() }));
      if (answer) await this.sendNew(answer.found, isCheck);
      // Without a rider, it is of no use: the next ping causes a signal again.
      this.waiting = undefined;
    }
    this.isReading = false;
  }

  private async sendNew(found: FoundOrder | undefined, isCheck: boolean): Promise<void> {
    if (this.isOver) return;
    if (!found) return this.end();

    const { rows, now } = found;
    let hasNewRider = false;
    this.guard(() => {
      this.facts = etaFactsOf(rows);
      hasNewRider = this.sendEvents(rows, this.lastId).has('assignment');
      this.endIfOver(rows);
    });
    if (this.isOver) return;

    if (hasNewRider || (isCheck && this.facts?.hasRider)) {
      const stored = await this.orLog(() => this.source.readPosition(rows));
      if (this.isOver) return;
      if (stored) this.guard(() => this.sendLocation(stored, now));
    }
    const { waiting } = this;
    if (waiting && this.facts?.hasRider) {
      this.guard(() => this.sendLocation(waiting, waiting.at));
    }
    this.guard(() => this.sendEta(now, isCheck));
  }

  /** Nothing if the client already knows this position or a newer one. */
  private sendLocation(position: LatestPosition, now: Date): void {
    if (this.isOver || !this.facts) return;
    if (this.position && position.at <= this.position.at) return;
    const next = etaOf(this.facts, position, now);
    if (!next) return;
    const eta = this.shown ? smooth(this.shown, next) : next;
    this.position = position;
    this.shown = eta;
    this.isEtaDue = false;
    this.hasMovedSinceCheck = true;
    const data: LocationEventDto = {
      order_id: this.source.orderId,
      ...toLocationDto(position),
      eta: toEtaDto(eta),
    };
    this.send('location', data);
  }

  /** Only if it is due, or if a check finds that the arrival has moved without a ping. */
  private sendEta(now: Date, isCheck: boolean): void {
    if (this.isOver || !this.facts) return;
    const isSilent = isCheck && !this.hasMovedSinceCheck;
    if (isCheck) this.hasMovedSinceCheck = false;
    const eta = etaOf(this.facts, this.position, now);
    if (!eta || !(this.isEtaDue || (isSilent && hasMoved(this.shown, eta)))) return;
    this.shown = eta;
    this.isEtaDue = false;
    const data: EtaEventDto = {
      order_id: this.source.orderId,
      eta: toEtaDto(eta),
      at: now.toISOString(),
    };
    this.send('eta', data);
  }

  /** Returns nothing after a failure. The stream stays open. */
  private async orLog<T>(read: () => Promise<T>): Promise<T | undefined> {
    try {
      return await read();
    } catch (error) {
      if (!this.isOver) {
        this.logger.warn({ err: error, order_id: this.source.orderId }, 'tracking.read_failed');
      }
      return undefined;
    }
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
      if (event.type === 'status' || event.type === 'assignment') this.isEtaDue = true;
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

function newerOf(one: LatestPosition | undefined, other: LatestPosition): LatestPosition {
  return one && one.at > other.at ? one : other;
}

/** In whole seconds, because two checks can be some milliseconds less than 30 s apart. */
function hasMoved(shown: Eta | undefined, next: Eta): boolean {
  const milliseconds = next.eta_at.getTime() - (shown?.eta_at.getTime() ?? 0);
  return Math.abs(Math.round(milliseconds / 1_000)) >= MOVED_SECONDS;
}

/** Without the speed, which is only for the ETA. */
function toLocationDto({ lat, lng, heading, at }: LatestPosition): RiderLocationDto {
  return { lat, lng, heading, at: at.toISOString() };
}
