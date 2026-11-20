import { describe, expect, it } from 'vitest';
import {
  TAX_ID_LIST_LIMIT,
  createCustomerRecordsClient,
  type CustomerRecordsApi,
} from '../src/customers/stripe-client.js';

function fakeApi(
  over: {
    retrieve?: ReturnType<CustomerRecordsApi['customers']['retrieve']>;
    list?: Awaited<ReturnType<CustomerRecordsApi['customers']['listTaxIds']>>;
  } = {},
) {
  const calls: unknown[][] = [];
  const api: CustomerRecordsApi = {
    customers: {
      retrieve: (id) => {
        calls.push(['retrieve', id]);
        return (
          over.retrieve ??
          Promise.resolve({
            id,
            livemode: false,
            created: 5,
            metadata: { firebaseUid: 'u' },
            tax_exempt: null,
          })
        );
      },
      listTaxIds: (id, params) => {
        calls.push(['listTaxIds', id, params]);
        return Promise.resolve(over.list ?? { data: [], has_more: false });
      },
    },
  };
  return { api, calls };
}

describe('the customer record client', () => {
  it('lists at most 100 tax IDs in one call, and reports that there are more', async () => {
    const { api, calls } = fakeApi({
      list: {
        data: [{ id: 'txi_1', type: 'eu_vat', verification: { status: 'verified' } }],
        has_more: true,
      },
    });
    const page = await createCustomerRecordsClient(api).taxIds?.list('cus_1');
    expect(TAX_ID_LIST_LIMIT).toBe(100);
    expect(calls).toEqual([['listTaxIds', 'cus_1', { limit: 100 }]]);
    expect(page?.hasMore).toBe(true);
    expect((await createCustomerRecordsClient(fakeApi().api).taxIds?.list('cus_1'))?.hasMore).toBe(
      false,
    );
  });

  it('leaves out the mode and the creation time when Stripe gives none, and answers null for missing metadata and tax-exempt setting', async () => {
    const { api } = fakeApi({ retrieve: Promise.resolve({ id: 'cus_1' }) });
    const record = await createCustomerRecordsClient(api).customers.retrieve('cus_1');
    expect(record).toEqual({ id: 'cus_1', metadata: null, tax_exempt: null });
    expect(record).not.toHaveProperty('livemode');
    expect(record).not.toHaveProperty('created');
  });

  it('copies only the id, type and verification status of a tax ID, never its value, verified name or address', async () => {
    const { api } = fakeApi({
      list: {
        data: [
          {
            id: 'txi_1',
            type: 'eu_vat',
            value: 'GB123456789',
            country: 'GB',
            verification: {
              status: 'pending',
              verified_name: 'Acme Ltd',
              verified_address: '1 Road',
            },
          },
          { id: 'txi_2', type: 'gb_vat', verification: null },
        ] as never,
        has_more: false,
      },
    });
    const page = await createCustomerRecordsClient(api).taxIds?.list('cus_1');
    expect(page?.data).toEqual([
      { id: 'txi_1', type: 'eu_vat', verification_status: 'pending' },
      { id: 'txi_2', type: 'gb_vat', verification_status: null },
    ]);
    for (const entry of page?.data ?? [])
      expect(Object.keys(entry).sort()).toEqual(['id', 'type', 'verification_status']);
    expect(JSON.stringify(page)).not.toMatch(/GB123456789|Acme|Road|"GB"/);
  });

  it('copies only the kept fields of a customer, and answers a deleted one with its id and deleted flag', async () => {
    const full = {
      id: 'cus_1',
      livemode: false,
      created: 5,
      metadata: { firebaseUid: 'u' },
      tax_exempt: 'exempt',
      email: 'a@example.test',
      name: 'A',
      phone: '+44',
      address: { city: 'x' },
    };
    const client = createCustomerRecordsClient(
      fakeApi({ retrieve: Promise.resolve(full as never) }).api,
    );
    const customer = await client.customers.retrieve('cus_1');
    expect(customer).toEqual({
      id: 'cus_1',
      livemode: false,
      created: 5,
      metadata: { firebaseUid: 'u' },
      tax_exempt: 'exempt',
    });
    expect(JSON.stringify(customer)).not.toMatch(/example\.test|"A"|\+44|city/);
    const gone = await createCustomerRecordsClient(
      fakeApi({ retrieve: Promise.resolve({ id: 'cus_1', deleted: true }) }).api,
    ).customers.retrieve('cus_1');
    expect(gone).toEqual({ id: 'cus_1', deleted: true });
  });
});
