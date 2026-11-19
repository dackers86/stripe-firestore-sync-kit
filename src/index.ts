/** Package version. Kept equal to package.json by a test. */
export const VERSION = '0.0.0';

/** Placeholder type: the real public surface arrives in later slices. */
export interface KitPlaceholder {
  readonly version: string;
}

export { createWebhookHandler, defineWebhookConfig } from './webhook/handler.js';
export type {
  EventHandler,
  LogEntry,
  WebhookConfig,
  WebhookConfigInput,
  WebhookEvent,
  WebhookRequest,
  WebhookResponse,
} from './webhook/handler.js';
export { createMemoryEventStore } from './webhook/memory-store.js';
export type { MemoryEventStore } from './webhook/memory-store.js';
export { parseSignatureHeader, verifySignature } from './webhook/signature.js';
export type {
  ParsedSignatureHeader,
  VerifyFailure,
  VerifyInput,
  VerifyResult,
} from './webhook/signature.js';
export type { EventRecord, EventStore } from './webhook/store.js';
export { assertTestModeKey } from './test-key.js';
