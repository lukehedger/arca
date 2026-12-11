import { describe, expect, test } from 'bun:test';
import { mapErrorToResponse } from '@<project>/errors';
import type { APIGatewayProxyResult } from 'aws-lambda';
import { instrument } from '../index.ts';
import { fakeTelemetry } from './fake-telemetry.ts';
import { apiEvent, lambdaContext, respond } from './invocation.ts';

describe('instrument', () => {
  test('emits one info wide event carrying the request context', async () => {
    const fake = fakeTelemetry();

    await instrument(fake.telemetry, respond(200))(apiEvent(), lambdaContext());

    expect(fake.events).toHaveLength(1);
    expect(fake.events[0]).toMatchObject({
      level: 'info',
      message: 'invocation',
      keys: {
        route: 'POST /orders/{id}',
        request_id: 'lambda-request-1',
        client_id: 'client-1',
        status_code: 200,
        outcome: 'success',
      },
    });
  });

  test.each([
    [201, 'success'],
    [302, 'success'],
    [404, 'client_error'],
    [422, 'client_error'],
    [500, 'server_error'],
    [502, 'server_error'],
    [504, 'timeout'],
  ])('classifies a %i response as %s', async (statusCode, outcome) => {
    const fake = fakeTelemetry();

    await instrument(fake.telemetry, respond(statusCode))(
      apiEvent(),
      lambdaContext(),
    );

    expect(fake.events[0]?.keys.outcome).toBe(outcome);
  });

  test('records a failed assertion behind a mapped 500 as assertion_failed', async () => {
    const fake = fakeTelemetry();
    const failure = new Error('Balance is negative after the command');
    failure.name = 'AssertionError';
    const handler = async (): Promise<APIGatewayProxyResult> =>
      mapErrorToResponse(failure, 'lambda-request-1');

    await instrument(fake.telemetry, handler)(apiEvent(), lambdaContext());

    expect(fake.events[0]?.keys).toMatchObject({
      status_code: 500,
      outcome: 'assertion_failed',
    });
  });

  test('records a thrown failed assertion as assertion_failed', async () => {
    const fake = fakeTelemetry();
    const handler = async (): Promise<APIGatewayProxyResult> => {
      const failure = new Error('Balance is negative after the command');
      failure.name = 'AssertionError';
      throw failure;
    };

    await instrument(fake.telemetry, handler)(
      apiEvent(),
      lambdaContext(),
    ).catch(() => {});

    expect(fake.events[0]?.keys.outcome).toBe('assertion_failed');
  });

  test('annotates the trace inside the handler subsegment', async () => {
    const fake = fakeTelemetry();

    await instrument(fake.telemetry, respond(201))(apiEvent(), lambdaContext());

    expect(Object.fromEntries(fake.annotations)).toEqual({
      route: 'POST /orders/{id}',
      client_id: 'client-1',
      status_code: 201,
      outcome: 'success',
    });
  });

  test('keeps keys the handler recorded on the wide event', async () => {
    const fake = fakeTelemetry();
    const handler = async (): Promise<APIGatewayProxyResult> => {
      fake.telemetry.logger.appendKeys({ order_id: 'order-1' });
      return { statusCode: 200, body: '{}' };
    };

    await instrument(fake.telemetry, handler)(apiEvent(), lambdaContext());

    expect(fake.events[0]?.keys.order_id).toBe('order-1');
  });

  test('a throwing handler emits an error wide event and rethrows', async () => {
    const fake = fakeTelemetry();
    const failure = new Error('Order store unavailable');
    const handler = async (): Promise<APIGatewayProxyResult> => {
      throw failure;
    };

    await expect(
      instrument(fake.telemetry, handler)(apiEvent(), lambdaContext()),
    ).rejects.toBe(failure);

    expect(fake.events).toHaveLength(1);
    expect(fake.events[0]).toMatchObject({
      level: 'error',
      message: 'invocation',
      error: failure,
      keys: { outcome: 'server_error' },
    });
  });

  test('classifies a thrown timeout, including one wrapped as a cause, as timeout', async () => {
    const fake = fakeTelemetry();
    const handler = async (): Promise<APIGatewayProxyResult> => {
      throw new Error('Partner call failed', {
        cause: new DOMException('The operation was aborted', 'AbortError'),
      });
    };

    await instrument(fake.telemetry, handler)(
      apiEvent(),
      lambdaContext(),
    ).catch(() => {});

    expect(fake.events[0]?.keys.outcome).toBe('timeout');
  });

  test('flushes metrics whether the handler returns or throws', async () => {
    const fake = fakeTelemetry();
    const failing = async (): Promise<APIGatewayProxyResult> => {
      throw new Error('Order store unavailable');
    };

    await instrument(fake.telemetry, respond(200))(apiEvent(), lambdaContext());
    await instrument(fake.telemetry, failing)(
      apiEvent(),
      lambdaContext(),
    ).catch(() => {});

    expect(fake.flushes()).toBe(2);
  });

  test('resets keys a previous invocation left in a warm container', async () => {
    const fake = fakeTelemetry();
    fake.telemetry.logger.appendKeys({ order_id: 'previous-order' });
    fake.telemetry.metrics.addDimensions({ channel: 'web' });

    await instrument(fake.telemetry, respond(200))(apiEvent(), lambdaContext());

    expect(fake.events[0]?.keys).not.toHaveProperty('order_id');
    expect(fake.dimensionSets).not.toContainEqual({ channel: 'web' });
  });

  test('ignores a client id header, so only the authorizer sets client_id', async () => {
    const fake = fakeTelemetry();

    await instrument(fake.telemetry, respond(200))(
      apiEvent({ claims: {}, headers: { 'Client-Id': 'spoofed' } }),
      lambdaContext(),
    );

    expect(fake.events[0]?.keys).not.toHaveProperty('client_id');
  });

  test('omits a client_id claim that is not a string', async () => {
    const fake = fakeTelemetry();

    await instrument(fake.telemetry, respond(200))(
      apiEvent({ claims: { client_id: 42 } }),
      lambdaContext(),
    );

    expect(fake.events[0]?.keys).not.toHaveProperty('client_id');
  });
});
