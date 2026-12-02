// Lists a price that Checkout and the sheets may sell, in the emulator's document sampleConfig/prices:
// node test/set-prices.mjs <price id> payment|subscription
const [id, kind] = process.argv.slice(2);
if (!/^price_[A-Za-z0-9_]+$/.test(id ?? '') || !['payment', 'subscription'].includes(kind ?? '')) {
  throw new Error('usage: node test/set-prices.mjs <price id> payment|subscription');
}
const url = new URL(
  'http://127.0.0.1:8080/v1/projects/demo-kit-app/databases/(default)/documents/sampleConfig/prices',
);
url.searchParams.append('updateMask.fieldPaths', id);
const answer = await fetch(url, {
  method: 'PATCH',
  headers: { authorization: 'Bearer owner', 'content-type': 'application/json' },
  body: JSON.stringify({ fields: { [id]: { stringValue: kind } } }),
});
console.log(answer.status, answer.ok ? `${id} is listed for ${kind}` : await answer.text());
