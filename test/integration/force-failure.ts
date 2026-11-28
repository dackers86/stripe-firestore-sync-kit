// For checking the clean-up: with KIT_IT_FORCE_FAILURE=after-each every test fails after its own work, and with =during every wait for a document
// fails at once, in the middle of a test (see waitFor). The final clean-up check is left alone.
import { afterEach, expect } from 'vitest';

if (process.env['KIT_IT_FORCE_FAILURE'] === 'after-each') {
  afterEach(() => {
    if (expect.getState().testPath?.endsWith('zz-sweep.test.ts') === true) return;
    // a made-up event, printed and compared over several lines: no line of it may reach the output
    const event = { id: 'evt_forced_check', object: 'event', data: { note: 'forced-event-body' } };
    // none of what a test writes may be printed or kept
    console.log(JSON.stringify(event, null, 2));
    process.stdout.write(`${JSON.stringify(event, null, 2)}\n`);
    // and a part of it with no marker line, written straight to both output streams
    process.stdout.write('forced-partial-body "note": "x"\n');
    process.stderr.write('forced-partial-body\n');
    expect(event, 'failure forced to check the clean-up').toEqual({});
  });
}
