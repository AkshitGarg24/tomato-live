import { setTimeout as sleep } from 'node:timers/promises';
import { afterCommit } from '../../src/queue/after-commit';

async function durationOf(work: Promise<void>): Promise<number> {
  const startedAt = performance.now();
  await work;
  return performance.now() - startedAt;
}

it('waits for all steps', async () => {
  const done: string[] = [];
  const step = async (name: string, milliseconds: number) => {
    await sleep(milliseconds);
    done.push(name);
  };
  await afterCommit([step('slow', 100), step('fast', 10)]);

  expect(done).toEqual(['fast', 'slow']);
});

it('returns after 1 second in total if steps do not end', async () => {
  const endless = () => new Promise<void>(() => undefined);
  const duration = await durationOf(afterCommit([endless(), endless()]));

  expect(duration).toBeGreaterThan(950);
  expect(duration).toBeLessThan(1_500);
});

it('does not throw when a step fails, and still waits for the others', async () => {
  let isDone = false;
  const other = sleep(50).then(() => void (isDone = true));
  await afterCommit([Promise.reject(new Error('Test failure')), other]);

  expect(isDone).toBe(true);
});
