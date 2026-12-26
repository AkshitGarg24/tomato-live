import type { ChainableCommander } from 'ioredis';

/** Sends the commands in one round trip and returns their results. Throws if one of them failed. */
export async function runCommands(commands: ChainableCommander): Promise<unknown[]> {
  let results: [error: Error | null, result?: unknown][];
  try {
    results = (await commands.exec()) ?? [];
  } catch (error) {
    // Redis discards a transaction when it refuses one of its commands. Only the error of that
    // command has the reason.
    const { previousErrors = [] } = error as { previousErrors?: Error[] };
    throw previousErrors[0] ?? error;
  }
  // exec() does not throw when a command fails while it runs: it returns the error of each command.
  const failure = results.find(([error]) => error)?.[0];
  if (failure) throw failure;
  return results.map(([, result]) => result);
}
