import type { Redis } from 'ioredis';
import { runCommands } from './run-commands';

export type Message = [channel: string, content: object];

/**
 * Sends the messages in one round trip. Never throws: what they tell is already stored. The caller
 * logs a failure.
 */
export async function publish(
  redis: Redis,
  messages: Message[],
  onFailure: (error: unknown) => void,
): Promise<void> {
  if (messages.length === 0) return;
  try {
    const pipeline = redis.pipeline();
    for (const [channel, content] of messages) pipeline.publish(channel, JSON.stringify(content));
    await runCommands(pipeline);
  } catch (error) {
    onFailure(error);
  }
}
