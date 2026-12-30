export interface TagStore {
  listMappings(options?: {
    readonly startAfter?: string;
  }): AsyncIterable<{ readonly uid: string; readonly customerId: string; readonly cursor: string }>;
}

export interface TagStripe {
  customers: {
    retrieve(id: string): Promise<unknown>;
    update(
      id: string,
      params: { metadata: Record<string, string> },
      options: { idempotencyKey: string },
    ): Promise<unknown>;
  };
}

export interface TagResult {
  mapped: number;
  tagged: number;
  change: number;
  changed: number;
  gone: number;
  differing: number;
  errors: number;
  stopped?: string;
  next?: string;
}

export function wantedEntries(input: unknown): [string, string][];

export function tagCustomers(input: {
  store: TagStore;
  stripe: TagStripe;
  metadata: unknown;
  write?: boolean;
  startAfter?: string;
}): Promise<TagResult>;

export function run(input: {
  args: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
  out?: (line: string) => void;
  open?: (input: {
    key: string;
    project: string;
    collection: string | undefined;
  }) => Promise<{ store: TagStore; stripe: TagStripe }>;
}): Promise<number>;
