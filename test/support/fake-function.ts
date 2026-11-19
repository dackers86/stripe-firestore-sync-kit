import type { FunctionRequest, FunctionResponse } from '../../src/webhook/function.js';

export interface FakeResponse extends FunctionResponse {
  statusCode: number | undefined;
  body: unknown;
}

/** An Express-shaped response that records what the wrapper wrote. */
export function fakeResponse(): FakeResponse {
  const response: FakeResponse = {
    statusCode: undefined,
    body: undefined,
    status(code) {
      response.statusCode = code;
      return response;
    },
    json(body) {
      response.body = body;
      return undefined;
    },
  };
  return response;
}

export function fakeRequest(
  overrides: Partial<FunctionRequest> & { body?: unknown } = {},
): FunctionRequest {
  return { method: 'POST', headers: {}, ...overrides };
}
