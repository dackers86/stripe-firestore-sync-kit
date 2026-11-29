// Signs one event with the local webhook secret and sends it to the emulator:
// node test/send-test-event.mjs [stripeWebhook|queuedWebhook] [event id] [wrong-secret|changed-body|old|livemode]
// The last argument makes a delivery that the kit must refuse.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [name = 'stripeWebhook', id = 'evt_local_1', fault] = process.argv.slice(2);
if (![undefined, 'wrong-secret', 'changed-body', 'old', 'livemode'].includes(fault)) {
  throw new Error('unknown fault');
}
const secrets = readFileSync('functions/.secret.local', 'utf8');
const secret = /^STRIPE_WEBHOOK_SECRET=(.+)$/m.exec(secrets)[1];
// A type with no handler, so nothing is fetched from Stripe.
const body = JSON.stringify({
  id,
  object: 'event',
  type: 'customer.discount.created',
  livemode: fault === 'livemode',
  data: { object: { id: 'di_local_1' } },
});
const time = Math.floor(Date.now() / 1000) - (fault === 'old' ? 600 : 0);
const signature = createHmac('sha256', fault === 'wrong-secret' ? `${secret}x` : secret)
  .update(`${time}.${body}`)
  .digest('hex');
const answer = await fetch(`http://127.0.0.1:5001/demo-kit-app/us-central1/${name}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'stripe-signature': `t=${time},v1=${signature}` },
  body: fault === 'changed-body' ? `${body} ` : body,
});
console.log(answer.status, await answer.text());
