import { Body, Controller, Get, Param, Post, Res, UnauthorizedException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsPositive, IsString, ValidateNested } from 'class-validator';
import type { Response } from 'express';
import request from 'supertest';
import { Public } from '../../src/common/auth/public.decorator';
import { AppException } from '../../src/common/errors/app.exception';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { createTestApp, TestApp } from '../support/test-app';

class ItemDto {
  @IsPositive()
  quantity!: number;
}

class OrderDto {
  @IsString()
  note!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ItemDto)
  items!: ItemDto[];
}

@Controller('test')
@Public()
class TestController {
  @Post('orders')
  create(@Body() body: OrderDto): OrderDto {
    return body;
  }

  @Get('items/:id')
  find(@Param('id') id: string): string {
    return id;
  }

  @Get('conflict')
  conflict(): void {
    throw new AppException('INVALID_TRANSITION', 'Cannot move order.', { from: 'PLACED' });
  }

  @Get('missing')
  missing(): void {
    throw new AppException('NOT_FOUND', 'Order not found.');
  }

  @Get('unauthorized')
  unauthorized(): void {
    throw new UnauthorizedException('Log in first.');
  }

  @Get('crash')
  crash(): void {
    throw new Error('secret database details');
  }

  @Get('crash-text')
  crashWithText(): void {
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw 'secret database details';
  }

  @Get('crash-midway')
  crashMidway(@Res() res: Response): void {
    res.write('first part');
    throw new Error('secret database details');
  }
}

describe('error format', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp([TestController]);
  });
  afterAll(() => testApp.app.close());

  const http = () => request(testApp.app.getHttpServer());
  const errorOf = (response: request.Response) => (response.body as ErrorResponse).error;

  it('has exactly the agreed fields', async () => {
    const response = await http().get('/test/conflict').set('X-Request-Id', 'req-1').expect(409);

    expect(response.body).toEqual({
      error: {
        code: 'INVALID_TRANSITION',
        message: 'Cannot move order.',
        details: { from: 'PLACED' },
        request_id: 'req-1',
        timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) as string,
      },
    });
  });

  it('separates a missing record from an unknown URL', async () => {
    const missing = await http().get('/test/missing').expect(404);
    const unknown = await http().get('/nope?access_token=hidden').expect(404);

    expect(errorOf(missing)).toMatchObject({ code: 'NOT_FOUND', details: {} });
    expect(errorOf(unknown)).toMatchObject({
      code: 'ROUTE_NOT_FOUND',
      message: 'Route GET /nope does not exist.',
      details: {},
    });
  });

  it("maps Nest's own exceptions to our codes", async () => {
    const response = await http().get('/test/unauthorized').expect(401);

    expect(errorOf(response)).toMatchObject({ code: 'UNAUTHENTICATED', message: 'Log in first.' });
  });

  describe('validation', () => {
    it('lists each problem with the path of its field', async () => {
      const response = await http()
        .post('/test/orders')
        .send({ note: 5, items: [{ quantity: 1 }, { quantity: -1 }] })
        .expect(400);

      expect(errorOf(response)).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: {
          fields: [
            { field: 'note', issue: 'must be a string' },
            { field: 'items[1].quantity', issue: 'must be a positive number' },
          ],
        },
      });
    });

    it('removes unknown fields instead of rejecting them', async () => {
      const response = await http()
        .post('/test/orders')
        .send({ note: 'hi', extra: 1, items: [{ quantity: 1, extra: 1 }] })
        .expect(201);

      expect(response.body).toEqual({ note: 'hi', items: [{ quantity: 1 }] });
    });

    it('lists at most 50 problems', async () => {
      const response = await http()
        .post('/test/orders')
        .send({ note: 'hi', items: Array.from({ length: 1000 }, () => ({})) })
        .expect(400);

      expect(errorOf(response).details.fields).toHaveLength(50);
    });

    it('reports a missing body', async () => {
      const response = await http().post('/test/orders').expect(400);

      expect(errorOf(response).code).toBe('VALIDATION_FAILED');
    });
  });

  describe('unreadable requests', () => {
    it('answers malformed JSON with 400 and no field list', async () => {
      const response = await http().post('/test/orders').type('json').send('{bad').expect(400);

      expect(errorOf(response)).toMatchObject({
        code: 'VALIDATION_FAILED',
        message: 'Request body is not valid JSON.',
        details: {},
      });
      expect(errorOf(response).details).toEqual({});
      expect(errorOf(response).request_id).toBe(response.headers['x-request-id']);
    });

    it('answers a body over 100 kB with 413', async () => {
      const response = await http()
        .post('/test/orders')
        .send({ note: 'a'.repeat(101 * 1024) })
        .expect(413);

      expect(errorOf(response).code).toBe('PAYLOAD_TOO_LARGE');
    });

    it.each([
      ['charset', 'Content-Type', 'application/json; charset=latin1'],
      ['compression', 'Content-Encoding', 'unknown'],
    ])('answers an unsupported %s with 415', async (_name, header, value) => {
      const response = await http()
        .post('/test/orders')
        .type('json')
        .set(header, value)
        .send('{}')
        .expect(415);

      expect(errorOf(response).code).toBe('UNSUPPORTED_MEDIA_TYPE');
    });

    it('answers a badly encoded URL with 400', async () => {
      const response = await http().get('/test/items/%FF').expect(400);

      expect(errorOf(response).code).toBe('VALIDATION_FAILED');
    });
  });

  describe('crashes', () => {
    it.each(['/test/crash', '/test/crash-text'])('hides the details of %s', async (path) => {
      const response = await http().get(path).expect(500);

      expect(errorOf(response)).toMatchObject({ code: 'INTERNAL_ERROR', details: {} });
      expect(response.text).not.toContain('secret');
      expect(response.text).not.toContain('.ts');
    });

    it('breaks the connection when the response had already started', async () => {
      await expect(http().get('/test/crash-midway')).rejects.toThrow();

      expect(JSON.parse(testApp.logLines.at(-1)!)).toMatchObject({
        level: 'error',
        path: '/test/crash-midway',
        err: { message: 'secret database details' },
      });
    });
  });
});
