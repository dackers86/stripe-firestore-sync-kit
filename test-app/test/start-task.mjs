// Starts a task function of the app on the emulator, as trusted code does: node test/start-task.mjs backfill|catalogueSync
const [name] = process.argv.slice(2);
if (!['backfill', 'catalogueSync'].includes(name ?? '')) {
  throw new Error('usage: node test/start-task.mjs backfill|catalogueSync');
}
const answer = await fetch(`http://127.0.0.1:5001/demo-kit-app/us-central1/${name}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ data: {} }),
});
console.log(answer.status, await answer.text());
