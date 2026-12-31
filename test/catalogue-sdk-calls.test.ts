import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCatalogueStripeClient } from '../src/catalogue/stripe-client.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

const product = (over: Record<string, unknown> = {}) => ({
  id: 'prod_fake1',
  name: 'Fake product',
  active: true,
  description: null,
  default_price: 'price_fake1',
  livemode: false,
  created: 1_800_000_000,
  images: ['https://files.example.test/pro.png'],
  ...over,
});
const price = (over: Record<string, unknown> = {}) => ({
  id: 'price_fake1',
  product: 'prod_fake1',
  active: true,
  currency: 'gbp',
  unit_amount: 1200,
  type: 'recurring',
  recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
  lookup_key: null,
  livemode: false,
  created: 1_800_000_000,
  metadata: { secret: 'x' },
  ...over,
});
const missing = Object.assign(new Error('no such object'), { code: 'resource_missing' });

describe('createCatalogueStripeClient: products through the SDK', () => {
  it('retrieves a product by id and copies out only the fields the kit reads', async () => {
    const retrieve = vi.fn().mockResolvedValue(product({ default_price: { id: 'price_fake9' } }));
    sdk.resources['products'] = { retrieve };
    const result = await createCatalogueStripeClient(TEST_KEY).products.retrieve('prod_fake1');
    expect(retrieve).toHaveBeenCalledWith('prod_fake1');
    expect(result).toEqual({
      id: 'prod_fake1',
      name: 'Fake product',
      active: true,
      description: null,
      default_price: 'price_fake9',
      images: ['https://files.example.test/pro.png'],
      metadata: {},
      livemode: false,
      created: 1_800_000_000,
    });
  });

  it('answers null for a deleted product and for a resource_missing error, and throws any other error', async () => {
    const other = new Error('network down');
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({ id: 'prod_gone', deleted: true })
      .mockRejectedValueOnce(missing)
      .mockRejectedValueOnce(other);
    sdk.resources['products'] = { retrieve };
    const client = createCatalogueStripeClient(TEST_KEY);
    expect(await client.products.retrieve('prod_gone')).toBeNull();
    expect(await client.products.retrieve('prod_none')).toBeNull();
    await expect(client.products.retrieve('prod_x')).rejects.toBe(other);
  });

  it('lists products with the given params, leaves deleted ones out and keeps has_more', async () => {
    const list = vi.fn().mockResolvedValue({
      data: [product(), { id: 'prod_gone', deleted: true }, product({ id: 'prod_fake2' })],
      has_more: true,
    });
    sdk.resources['products'] = { list };
    const page = await createCatalogueStripeClient(TEST_KEY).products.list({
      limit: 100,
      active: true,
    });
    expect(list).toHaveBeenCalledWith({ limit: 100, active: true });
    expect(page.data.map((p) => p.id)).toEqual(['prod_fake1', 'prod_fake2']);
    expect(page.has_more).toBe(true);
  });
});

describe('createCatalogueStripeClient: prices through the SDK', () => {
  it('retrieves a price by id and copies out only the fields the kit reads, with the product id from a string or an object', async () => {
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce(price())
      .mockResolvedValueOnce(
        price({ product: { id: 'prod_fake7' }, recurring: null, type: 'one_time' }),
      );
    sdk.resources['prices'] = { retrieve };
    const client = createCatalogueStripeClient(TEST_KEY);
    const first = await client.prices.retrieve('price_fake1');
    expect(first).toEqual({
      id: 'price_fake1',
      product: 'prod_fake1',
      active: true,
      currency: 'gbp',
      unit_amount: 1200,
      type: 'recurring',
      recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
      transform_quantity: null,
      lookup_key: null,
      livemode: false,
      created: 1_800_000_000,
    });
    expect(retrieve).toHaveBeenCalledWith('price_fake1', { expand: ['tiers', 'currency_options'] });
    const second = await client.prices.retrieve('price_fake2');
    expect(second).toMatchObject({ product: 'prod_fake7', recurring: null, type: 'one_time' });
  });

  it('answers null for a resource_missing error and throws any other error', async () => {
    const other = new Error('network down');
    sdk.resources['prices'] = {
      retrieve: vi.fn().mockRejectedValueOnce(missing).mockRejectedValueOnce(other),
    };
    const client = createCatalogueStripeClient(TEST_KEY);
    expect(await client.prices.retrieve('price_none')).toBeNull();
    await expect(client.prices.retrieve('price_x')).rejects.toBe(other);
  });

  it('lists prices with the given params and keeps has_more', async () => {
    const list = vi
      .fn()
      .mockResolvedValue({ data: [price(), price({ id: 'price_fake2' })], has_more: false });
    sdk.resources['prices'] = { list };
    const page = await createCatalogueStripeClient(TEST_KEY).prices.list({
      limit: 100,
      active: true,
    });
    expect(list).toHaveBeenCalledWith({
      limit: 100,
      active: true,
      expand: ['data.tiers', 'data.currency_options'],
    });
    expect(page.data.map((p) => p.id)).toEqual(['price_fake1', 'price_fake2']);
    expect(page.has_more).toBe(false);
  });

  it('lists the prices of one product when asked, and passes the product id on unchanged', async () => {
    const list = vi.fn().mockResolvedValue({ data: [price()], has_more: false });
    sdk.resources['prices'] = { list };
    await createCatalogueStripeClient(TEST_KEY).prices.list({
      product: 'prod_fake1',
      limit: 100,
      active: true,
    });
    expect(list).toHaveBeenCalledWith({
      product: 'prod_fake1',
      limit: 100,
      active: true,
      expand: ['data.tiers', 'data.currency_options'],
    });
  });
});
