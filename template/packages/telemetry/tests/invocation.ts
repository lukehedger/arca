import type {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  Context,
} from 'aws-lambda';

export const apiEvent = (
  overrides: {
    readonly claims?: Readonly<Record<string, unknown>>;
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
): APIGatewayProxyEvent => ({
  resource: '/orders/{id}',
  path: '/orders/order-1',
  httpMethod: 'POST',
  body: '{}',
  headers: { ...overrides.headers },
  multiValueHeaders: {},
  isBase64Encoded: false,
  pathParameters: { id: 'order-1' },
  queryStringParameters: null,
  multiValueQueryStringParameters: null,
  stageVariables: null,
  requestContext: {
    accountId: '123456789012',
    apiId: 'api',
    authorizer: { claims: overrides.claims ?? { client_id: 'client-1' } },
    protocol: 'HTTP/1.1',
    httpMethod: 'POST',
    identity: {
      accessKey: null,
      accountId: null,
      apiKey: null,
      apiKeyId: null,
      caller: null,
      clientCert: null,
      cognitoAuthenticationProvider: null,
      cognitoAuthenticationType: null,
      cognitoIdentityId: null,
      cognitoIdentityPoolId: null,
      principalOrgId: null,
      sourceIp: '127.0.0.1',
      user: null,
      userAgent: null,
      userArn: null,
    },
    path: '/orders/order-1',
    stage: 'test',
    requestId: 'gateway-request-1',
    requestTimeEpoch: 1_700_000_000_000,
    resourceId: 'resource',
    resourcePath: '/orders/{id}',
  },
});

export const lambdaContext = (remainingMs = 30_000): Context => ({
  callbackWaitsForEmptyEventLoop: false,
  functionName: 'orders',
  functionVersion: '1',
  invokedFunctionArn: 'arn:aws:lambda:eu-west-1:123456789012:function:orders',
  memoryLimitInMB: '1024',
  awsRequestId: 'lambda-request-1',
  logGroupName: '/aws/lambda/orders',
  logStreamName: 'stream',
  getRemainingTimeInMillis: () => remainingMs,
  done: () => {},
  fail: () => {},
  succeed: () => {},
});

export const respond =
  (statusCode: number) => async (): Promise<APIGatewayProxyResult> => ({
    statusCode,
    body: '{}',
  });

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const neverReturns = (): Promise<never> => new Promise<never>(() => {});
