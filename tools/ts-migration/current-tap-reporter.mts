import path from 'node:path';
import { tap, type TestEvent } from 'node:test/reporters';

// Node emits a global one-pass summary even for an empty module. Only the test
// process's summary names the entry and counts the cases it actually registered.
export default async function* currentTap(events: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  const entry = process.argv[1];
  let registered = 0;
  async function* observe(): AsyncGenerator<TestEvent, void> {
    for await (const event of events) {
      if (event.type === 'test:summary' && entry && event.data.file && path.relative(entry, event.data.file) === '') {
        registered = event.data.counts.tests;
      }
      yield event;
    }
  }
  yield* tap(observe());
  yield `# registered tests ${registered}\n`;
}
