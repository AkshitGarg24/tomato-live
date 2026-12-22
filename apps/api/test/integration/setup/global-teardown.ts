/** Runs once after all integration tests. */
export default async function globalTeardown(): Promise<void> {
  await Promise.all((globalThis.sharedContainers ?? []).map((container) => container.stop()));
}
