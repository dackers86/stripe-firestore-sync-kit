/** One document, as the erasure function uses it. A `DocumentReference` of `firebase-admin` fits. */
export interface ErasureDocumentRef {
  delete(): Promise<unknown>;
  /** Replaces the given fields of the document. A `DocumentReference` of `firebase-admin` has it; the erasure fails a step that needs it when it is missing. */
  update?(data: Record<string, unknown>): Promise<unknown>;
  get(): Promise<{ readonly exists: boolean; data(): Record<string, unknown> | undefined }>;
}

export interface ErasureQuerySnapshot {
  readonly docs: readonly { readonly id: string; data(): Record<string, unknown> }[];
}

/**
 * The Firestore reads and deletes the erasure function makes: documents by id, the documents of a collection whose field equals a value or, for a list, contains it, and an update of one document. The
 * `Firestore` of `firebase-admin` has this shape, so the package never imports `firebase-admin` itself.
 */
export interface ErasureDatabase {
  collection(path: string): {
    doc(id: string): ErasureDocumentRef;
    where(
      field: string,
      op: '==' | 'array-contains',
      value: string,
    ): { limit(count: number): { get(): Promise<ErasureQuerySnapshot> } };
  };
}

/** One object of a list, as far as ending billing reads it. */
export interface BillingObject {
  readonly id: string;
  readonly status: string | null;
}

/**
 * The Stripe calls that end what can still bill a customer. Every list gives all pages. `cancel` ends at once, with no final invoice and no
 * proration. `retrieve` answers `deleted: true` for a deleted customer and rejects for one that Stripe does not know.
 */
export interface BillingStripeClient {
  readonly customers: {
    /** A customer that Stripe has deleted answers `deleted: true`. For a live customer `metadata` holds its text metadata, which the erasure compares with `customerMetadata`. */
    retrieve(id: string): Promise<{
      readonly deleted?: boolean;
      readonly metadata?: Readonly<Record<string, string>>;
    }>;
  };
  readonly checkout: {
    readonly sessions: {
      list(params: { readonly customer: string }): Promise<readonly BillingObject[]>;
      expire(id: string): Promise<unknown>;
    };
  };
  readonly subscriptionSchedules: {
    list(params: { readonly customer: string }): Promise<readonly BillingSubscription[]>;
    cancel(id: string): Promise<unknown>;
  };
  readonly subscriptions: {
    /** The customer's subscriptions in every status. */
    list(params: { readonly customer: string }): Promise<readonly BillingSubscription[]>;
    cancel(id: string): Promise<unknown>;
  };
}

/** A subscription or a schedule of a list: its status is always given. */
export interface BillingSubscription {
  readonly id: string;
  readonly status: string;
}

/**
 * The Stripe client of the erasure and of the user-deleted handler. `customers.del` is the optional customer deletion: a customer that Stripe no
 * longer has counts as deleted. The other calls are needed unless `cancelSubscriptions` is false. The real client (see
 * `createErasureStripeClient`) has them all, and the fakes in the tests fit.
 */
export interface ErasureStripeClient {
  readonly customers: {
    del(id: string): Promise<{ readonly id?: string; readonly deleted?: boolean }>;
    retrieve?: BillingStripeClient['customers']['retrieve'];
    /**
     * Optional. The ids of the customers whose `firebaseUid` metadata is the user id, all pages. The erasure uses it to find a customer that was made but
     * never got a mapping. Stripe's search can be a minute behind, so a customer made in the last minute may not be found yet. Each answer carries the
     * customer's text metadata, which the erasure compares with `customerMetadata`; a customer answered without it matches no setting.
     */
    findByFirebaseUid?(uid: string): Promise<
      readonly {
        readonly id: string;
        readonly metadata?: Readonly<Record<string, string>>;
      }[]
    >;
  };
  readonly checkout?: BillingStripeClient['checkout'];
  readonly subscriptionSchedules?: BillingStripeClient['subscriptionSchedules'];
  readonly subscriptions?: BillingStripeClient['subscriptions'];
}
