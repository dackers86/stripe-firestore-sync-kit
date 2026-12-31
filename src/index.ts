/** Package version. Kept equal to package.json by a test. */
export const VERSION = '0.0.2'; // x-release-please-version

/** Placeholder type, kept for compatibility with the first release of the package skeleton. */
export interface KitPlaceholder {
  readonly version: string;
}

export {
  createEventProcessor,
  createWebhookHandler,
  defineWebhookConfig,
  parseEventFields,
} from './webhook/handler.js';
export type {
  EventHandler,
  ParsedEvent,
  ProcessResult,
  HandlerSkip,
  HandlerPartialSkip,
  LogEntry,
  WebhookConfig,
  WebhookConfigInput,
  WebhookEvent,
  WebhookRequest,
  WebhookResponse,
} from './webhook/handler.js';
export { createWebhookFunction } from './webhook/function.js';
export type {
  FunctionRequest,
  FunctionResponse,
  WebhookFunctionOptions,
} from './webhook/function.js';
export { createFirestoreEventStore } from './webhook/firestore-store.js';
export type {
  FirestoreDatabase,
  FirestoreDocumentRef,
  FirestoreEventStoreOptions,
  FirestoreSnapshot,
  FirestoreTransaction,
} from './webhook/firestore-store.js';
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
export { isModeObject } from './mode.js';
export type { ModeRefusal } from './mode.js';
export { assertStripeApiKey, stripeKeyMode } from './api-key.js';
export type { KeyedStripeClient, StripeKeyMode } from './api-key.js';
export {
  createCheckoutSession,
  createEmbeddedCheckoutSession,
  customerIdempotencyKey,
  defineCheckoutConfig,
  ensureCustomer,
} from './checkout/create-session.js';
export type {
  CheckoutConfig,
  CustomerDeps,
  CheckoutConfigInput,
  EmbeddedCheckoutConfigInput,
  EmbeddedCheckoutRequest,
  EmbeddedCheckoutResult,
  CheckoutPriceOptions,
  CheckoutErrorCode,
  CheckoutLogEntry,
  CheckoutRequest,
  CheckoutResult,
} from './checkout/create-session.js';
export { createCheckoutConfirmation } from './checkout/confirm-session.js';
export type {
  ConfirmCheckoutErrorCode,
  ConfirmCheckoutLogEntry,
  ConfirmCheckoutOptions,
  ConfirmCheckoutOrPaymentResult,
  ConfirmCheckoutRequest,
  ConfirmCheckoutResult,
  ConfirmPaymentOptions,
} from './checkout/confirm-session.js';
export { createMemoryCustomerStore } from './checkout/memory-store.js';
export { assertSupportedPrices, UnsupportedPriceError } from './checkout/price-support.js';
export type { PriceSupportClient, UnsupportedPriceCode } from './checkout/price-support.js';
export { STRIPE_API_VERSION, createStripeClient } from './checkout/stripe-client.js';
export type {
  CheckoutMode,
  CheckoutSessionParams,
  CustomerStore,
  StripeClient,
} from './checkout/types.js';
export {
  createPaymentSheet,
  definePaymentSheetConfig,
} from './payment-sheet/create-payment-sheet.js';
export { createPaymentSheetStripeClient } from './payment-sheet/stripe-client.js';
export {
  createSubscriptionSheet,
  defineSubscriptionSheetConfig,
} from './payment-sheet/create-subscription-sheet.js';
export { subscriptionIdempotencyKey } from './payment-sheet/subscription-key.js';
export type {
  SubscriptionSheetConfig,
  SubscriptionSheetConfigInput,
  SubscriptionSheetErrorCode,
  SubscriptionSheetLogEntry,
  SubscriptionSheetRequest,
  SubscriptionSheetResult,
} from './payment-sheet/create-subscription-sheet.js';
export { createSubscriptionSheetStripeClient } from './payment-sheet/subscription-stripe-client.js';
export type {
  SubscriptionSheetCreateParams,
  SubscriptionSheetAddress,
  SubscriptionSheetPrice,
  SubscriptionSheetStripeClient,
  SubscriptionSheetSubscription,
} from './payment-sheet/subscription-types.js';
export type {
  PaymentSheetConfig,
  PaymentSheetConfigInput,
  PaymentSheetErrorCode,
  PaymentSheetLogEntry,
  PaymentSheetRequest,
  PaymentSheetResult,
} from './payment-sheet/create-payment-sheet.js';
export type {
  PaymentSheetIntentParams,
  PaymentSheetPrice,
  PaymentSheetStripeClient,
} from './payment-sheet/types.js';
export { ErasureIncompleteError, createUserErasure } from './erasure/erase-user.js';
export { createErasureStripeClient } from './erasure/stripe-client.js';
export { CustomerSearchUnavailableError } from './erasure/search-unavailable.js';
export type { BillingEnded } from './erasure/end-billing.js';
export type {
  ErasureCollections,
  ErasureLogEntry,
  ErasureSummary,
  UserErasureEvent,
  UserErasureOptions,
} from './erasure/erase-user.js';
export type {
  ErasureDatabase,
  ErasureDocumentRef,
  ErasureQuerySnapshot,
  ErasureStripeClient,
  BillingStripeClient,
  BillingObject,
  BillingSubscription,
} from './erasure/types.js';
export { createPortalSession, definePortalConfig } from './portal/create-session.js';
export { createPortalStripeClient } from './portal/stripe-client.js';
export type {
  PortalConfig,
  PortalConfigInput,
  PortalErrorCode,
  PortalLogEntry,
  PortalRequest,
  PortalResult,
} from './portal/create-session.js';
export type {
  PortalCustomerStore,
  PortalSessionParams,
  PortalStripeClient,
} from './portal/types.js';
export { createPaymentHandlers } from './payments/handlers.js';
export type { PaymentHandlersInput } from './payments/handlers.js';
export { createFirestorePaymentStore } from './payments/firestore-payment-store.js';
export type {
  FirestorePaymentStoreOptions,
  PaymentDatabase,
  PaymentDocumentRef,
  PaymentSnapshot,
  PaymentTransaction,
} from './payments/firestore-payment-store.js';
export type {
  PaymentIntentObject,
  PaymentState,
  PaymentStore,
  PaymentStripeClient,
} from './payments/types.js';
export { createPaymentStripeClient } from './payments/stripe-client.js';
export { composeHandlers } from './webhook/compose.js';
export { decideWrite } from './subscriptions/order.js';
export { createMemorySubscriptionStore } from './subscriptions/memory-store.js';
export type { MemorySubscriptionStore } from './subscriptions/memory-store.js';
export type {
  StoredSubscription,
  SubscriptionItem,
  SubscriptionSnapshot,
  SubscriptionSource,
  SubscriptionStore,
  UserSubscription,
  UserSubscriptions,
  WriteResult,
  SubscriptionWritten,
} from './subscriptions/types.js';
export {
  createStripeSubscriptionSource,
  createSubscriptionSource,
  toSnapshot,
} from './subscriptions/stripe-source.js';
export type { RetrievedSubscription, SubscriptionsApi } from './subscriptions/stripe-source.js';
export {
  SUBSCRIPTION_EVENT_TYPES,
  createSubscriptionHandlers,
  subscriptionIdOf,
} from './subscriptions/sync.js';
export type { SubscriptionSyncLog, SubscriptionSyncOptions } from './subscriptions/sync.js';
export {
  attachUnlinkedSubscriptions,
  countUnlinkedSubscriptions,
  createUnlinkedAttachHandlers,
  MAX_ATTACH,
} from './subscriptions/unlinked.js';
export type { UnlinkedAttachOptions, UnlinkedAttachResult } from './subscriptions/unlinked.js';
export { createMemoryUnlinkedStore } from './subscriptions/unlinked-memory-store.js';
export { createFirestoreUnlinkedStore } from './subscriptions/unlinked-firestore-store.js';
export type {
  FirestoreUnlinkedStoreOptions,
  UnlinkedDatabase,
} from './subscriptions/unlinked-firestore-store.js';
export type {
  UnlinkedList,
  UnlinkedStore,
  UnlinkedSubscription,
} from './subscriptions/unlinked-types.js';
export { createFirestoreSubscriptionStore } from './subscriptions/firestore-store.js';
export type {
  FirestoreSubscriptionStoreOptions,
  SubscriptionDatabase,
} from './subscriptions/firestore-store.js';
export { createFirestoreInvoiceStore } from './invoices/firestore-invoice-store.js';
export type { FirestoreInvoiceStoreOptions } from './invoices/firestore-invoice-store.js';
export type {
  InvoiceObject,
  InvoiceState,
  InvoiceStore,
  InvoiceStripeClient,
} from './invoices/types.js';
export { createInvoiceHandlers } from './invoices/handlers.js';
export type { InvoiceHandlersInput } from './invoices/handlers.js';
export { createInvoiceStripeClient } from './invoices/stripe-client.js';
export { createFirestorePaymentFlagStore } from './payments/firestore-payment-flags.js';
export type { FlagRevisions, PaymentFlags, PaymentFlagStore } from './payments/types.js';
export { createFlagHandlers } from './payments/flag-handlers.js';
export type { FlagHandlersInput } from './payments/flag-handlers.js';
export type { ChargeObject, DisputeObject, FlagStripeClient } from './payments/types.js';
export { createFlagStripeClient } from './payments/flag-stripe-client.js';
export { EVENTS_RETENTION_DAYS, createBackfill } from './backfill/backfill.js';
export type {
  BackfillOptions,
  BackfillResult,
  EventPosition,
  EventsApi,
  EventsListParams,
  EventsPage,
} from './backfill/backfill.js';
export { createEventsApi, createStripeEventsApi } from './backfill/stripe-events.js';
export type { EventsListClient } from './backfill/stripe-events.js';
export { createFirestoreSessionStore } from './payments/firestore-session-store.js';
export type {
  SessionObject,
  SessionState,
  SessionStore,
  SessionStripeClient,
} from './payments/types.js';
export { createSessionHandlers } from './payments/session-handlers.js';
export type { SessionHandlersInput } from './payments/session-handlers.js';
export { createSessionStripeClient } from './payments/session-stripe-client.js';
export {
  createSubscriptionClaims,
  createUserClaimsRefresh,
  defineClaimsConfig,
  MAX_CLAIMS_BYTES,
} from './claims/subscription-claims.js';
export type {
  ClaimsConfig,
  ClaimsConfigInput,
  ClaimsLogEntry,
  UserClaimsOutcome,
  UserClaimsRefreshInput,
  UserClaimsRefreshResult,
} from './claims/subscription-claims.js';
export type { ClaimsAuth } from './claims/types.js';
export { createFirestoreEntitlementStore } from './entitlements/firestore-entitlement-store.js';
export type { EntitlementDatabase } from './entitlements/firestore-entitlement-store.js';
export type {
  ActiveEntitlements,
  CustomerObject,
  EntitlementState,
  EntitlementStore,
  EntitlementsStripeClient,
} from './entitlements/types.js';
export { ENTITLEMENT_EVENT_TYPE, createEntitlementHandlers } from './entitlements/handlers.js';
export type { EntitlementHandlersInput } from './entitlements/handlers.js';
export {
  createEntitlementsStripeClient,
  MAX_LISTED_ENTITLEMENTS,
} from './entitlements/stripe-client.js';
export { createFirestoreCatalogueStore } from './catalogue/firestore-catalogue-store.js';
export type { FirestoreCatalogueStoreOptions } from './catalogue/firestore-catalogue-store.js';
export type {
  CatalogueStore,
  PriceObject,
  PriceState,
  ProductObject,
  ProductState,
  Tombstone,
} from './catalogue/types.js';
export { createCatalogueHandlers } from './catalogue/handlers.js';
export type { CatalogueHandlersInput } from './catalogue/handlers.js';
export type { CatalogueStripeClient } from './catalogue/types.js';
export { syncCatalogue } from './catalogue/sync.js';
export type { CatalogueSyncOptions, CatalogueSyncResult } from './catalogue/sync.js';
export type { CatalogueListApi, CatalogueListParams, ListPage } from './catalogue/types.js';
export { createCatalogueStripeClient } from './catalogue/stripe-client.js';
export { createCatalogueLookup } from './catalogue/lookup.js';
export { createFirestoreDisplayCatalogue, displayProduct } from './catalogue/display.js';
export { refreshDisplayCatalogue } from './catalogue/refresh-display.js';
export type {
  DisplayRefreshStripe,
  RefreshDisplayCatalogueInput,
  RefreshDisplayCatalogueResult,
} from './catalogue/refresh-display.js';
export type {
  DisplayCatalogue,
  DisplayPrice,
  DisplayDatabase,
  DisplayProduct,
  DisplayStore,
  FirestoreDisplayCatalogueOptions,
} from './catalogue/display.js';
export type { PriceCatalogue } from './checkout/types.js';
export { createMemoryErasedStore } from './erasure/erased-memory-store.js';
export { createFirestoreErasedStore } from './erasure/erased-firestore-store.js';
export type { FirestoreErasedStoreOptions } from './erasure/erased-firestore-store.js';
export type { ErasedUserStore } from './erasure/erased-types.js';
export { createFirestoreCustomerStore } from './checkout/firestore-customer-store.js';
export { createFirestoreTrialStore } from './checkout/firestore-trial-store.js';
export type { FirestoreTrialStoreOptions } from './checkout/firestore-trial-store.js';
export { createMemoryTrialStore } from './checkout/memory-trial-store.js';
export type { TrialStore } from './checkout/types.js';
export type { FirestoreCustomerStoreOptions } from './checkout/firestore-customer-store.js';
export type { CustomerMetadata } from './customers/extra-metadata.js';
export { createCustomerOnUserCreated } from './auth/customer-on-user-created.js';
export type {
  AuthCustomerLogEntry,
  AuthCustomerOptions,
  UserCreatedEvent,
} from './auth/customer-on-user-created.js';
export { createCustomerOnUserDeleted } from './auth/customer-on-user-deleted.js';
export { createDeletedUsersCheck } from './auth/check-deleted-users.js';
export type {
  AuthUserLookup,
  CheckDeletedUsersLogEntry,
  CheckDeletedUsersOptions,
  DeletedUsersReport,
  DeletedUsersRun,
} from './auth/check-deleted-users.js';
export type { UserDeletedEvent, UserDeletedOptions } from './auth/customer-on-user-deleted.js';
export type { ListableCustomerStore, RemovableCustomerStore } from './checkout/types.js';
export { createCustomerRecordHandlers } from './customers/handlers.js';
export type { CustomerRecordHandlersInput } from './customers/handlers.js';
export { createFirestoreCustomerRecordStore } from './customers/firestore-record-store.js';
export {
  TAX_ID_LIST_LIMIT,
  createCustomerRecordsClient,
  createCustomerRecordsStripeClient,
} from './customers/stripe-client.js';
export type { CustomerRecordsApi } from './customers/stripe-client.js';
export type {
  CustomerRecordObject,
  CustomerRecordState,
  CustomerRecordStore,
  CustomerRecordsStripeClient,
  TaxIdObject,
  TaxIdsState,
} from './customers/types.js';
export { createMemoryEventLedger } from './webhook/memory-ledger.js';
export type { MemoryEventLedger } from './webhook/memory-ledger.js';
export { createFirestoreEventLedger } from './webhook/firestore-ledger.js';
export type {
  EventLedger,
  GivenUpLedgerRecord,
  GivenUpRecordStore,
  LedgerOutcome,
  LedgerRecord,
  QueuedLedgerRecord,
  QueuedRecordFinder,
  ReplayAttemptRecorder,
  ReplayAttemptResult,
  ReplayFailureRecorder,
  ReplayFailureResult,
  ReplayWaitRecorder,
  RequeueGivenUpResult as RequeueGivenUpRecordResult,
} from './webhook/ledger.js';
export {
  REPLAY_ATTEMPT_LIMIT,
  REPLAY_FAILURE_LIMIT,
  REPLAY_SPACING_HOURS,
} from './webhook/ledger.js';
export { requeueGivenUpEvents } from './webhook/requeue-given-up.js';
export type { RequeueGivenUpResult } from './webhook/requeue-given-up.js';
export { createQueuedEventReplay } from './webhook/replay-queued.js';
export type {
  EventRetrieveApi,
  QueuedEventReplayOptions,
  QueuedEventReplayResult,
} from './webhook/replay-queued.js';
export { createQueuedWebhookHandler } from './webhook/queued.js';
export type { QueuedWebhookInput } from './webhook/queued.js';
export { createEventWorker } from './webhook/worker.js';
export { EventWaitError } from './webhook/wait.js';
export type { EventWorkerInput, WorkerResult } from './webhook/worker.js';
export { createMemoryEventQueue } from './webhook/queue.js';
export type { EventQueue, MemoryEventQueue, QueuedEvent } from './webhook/queue.js';
