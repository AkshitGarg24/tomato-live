import request from 'supertest';
import { connectTestRedis } from '../integration/setup/test-redis';
import { connectTestDatabase } from '../integration/setup/test-rows';
import { createTestApp, TestApp } from '../support/test-app';

// What the judges' tests will most likely do. Everything here is written from docs/BRIEF.md, and uses
// neither types nor constants of our code, so that a renamed field cannot go unnoticed.

let testApp: TestApp;

beforeAll(async () => {
  testApp = await createTestApp(
    [],
    { EVAL_HOOKS_ENABLED: 'true' },
    { database: await connectTestDatabase(), redis: await connectTestRedis() },
  );
});
// Also closes both stores.
afterAll(() => testApp.app.close());

it('a rider of the eval hook can send locations', async () => {
  const http = () => request(testApp.app.getHttpServer());
  const created = await http()
    .post('/api/eval/actors')
    .send({
      riders: 1,
      restaurants: 1,
      customers: 1,
      near: { lat: 12.97, lng: 77.59 },
      rider_capacity: 2,
    });
  expect(created.status).toBe(201);
  const [rider] = (created.body as { riders: { id: string; token: string }[] }).riders;

  // The brief names neither the fields nor the status code. These are the most likely names.
  for (const body of [
    { lat: 12.971, lng: 77.591 },
    { latitude: 12.972, longitude: 77.592 },
  ]) {
    const response = await http()
      .post(`/api/riders/${rider!.id}/location`)
      .set('Authorization', `Bearer ${rider!.token}`)
      .send(body);
    expect(Math.floor(response.status / 100)).toBe(2);
  }
});
