import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';

test('only the active architecture command is published and the old forwarder is retired', () => {
  const {scripts}=JSON.parse(readFileSync('package.json','utf8'));
  assert.equal(scripts['validate:architecture:v1.4'],'node app/server/scripts/validate-v1-4-architecture.mjs');
  assert.equal(Object.hasOwn(scripts,'validate:architecture:v1.3'),false);
  assert.equal(existsSync('app/server/scripts/validate-v1-3-architecture.mjs'),false);
});
