import { createWebhookHandler, type WebhookConfigInput, type WebhookRequest } from './handler.js';

/** The part of a Firebase HTTPS function request (an Express request that carries the unmodified body as `rawBody`) that the wrapper reads. */
export interface FunctionRequest {
  readonly method: string;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** The request body exactly as received. A framework that parsed the body does not make this available, and the wrapper never rebuilds it from a parsed body. */
  readonly rawBody?: string | Uint8Array | undefined;
}

/** The part of the response the wrapper writes: a status and a small JSON body. */
export interface FunctionResponse {
  status(code: number): FunctionResponse;
  json(body: unknown): unknown;
}

export interface WebhookFunctionOptions extends Omit<WebhookConfigInput, 'endpointSecret'> {
  /**
   * The endpoint signing secret or a list of them, or a function that returns it. Pass a function so the value is read when a request arrives:
   * a secret parameter has no value while the function is being configured, for example `() => stripeWebhookSecret.value()`.
   */
  readonly endpointSecret: string | readonly string[] | (() => string | readonly string[]);
}

/**
 * Wraps the webhook handler for an HTTPS function. The wrapper hands the handler the raw body, the method and the headers and writes
 * its answer; it holds no state between requests. A request without a raw body is refused (400), because verifying a re-serialised
 * body would fail or, worse, verify something other than what was sent. A secret that cannot be read or is not a signing secret
 * answers 500 `misconfigured` and the answer never contains the secret.
 */
export function createWebhookFunction(
  options: WebhookFunctionOptions,
): (request: FunctionRequest, response: FunctionResponse) => Promise<void> {
  const { endpointSecret, ...rest } = options;
  return async (request, response) => {
    const send = (status: number, body: Readonly<Record<string, string | boolean>>): void => {
      response.status(status).json(body);
    };
    if (request.rawBody === undefined) {
      options.log?.({ code: 'missing_raw_body' });
      send(400, { error: 'missing_raw_body' });
      return;
    }
    let handle: (request: WebhookRequest) => ReturnType<ReturnType<typeof createWebhookHandler>>;
    try {
      const secret = typeof endpointSecret === 'function' ? endpointSecret() : endpointSecret;
      handle = createWebhookHandler({ ...rest, endpointSecret: secret });
    } catch {
      options.log?.({ code: 'misconfigured' });
      send(500, { error: 'misconfigured' });
      return;
    }
    const answer = await handle({
      method: request.method,
      headers: request.headers,
      rawBody: request.rawBody,
    });
    send(answer.status, answer.body);
  };
}
