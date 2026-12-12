// Optional pure-function parity check. Do not boot DSH, discover an install,
// read profiles/exemptions or mount a fixture as a plugin.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { archive, info, inputs, runtime, sample } from './fixture.mjs';
import { preflight } from '../lib/check.mjs';

test('official DSH 0.3.0-rc.1 pure compatibility check, no exemptions', {
  skip: !process.env.DSH_RUNTIME && 'Requires explicit isolated npm prefix',
}, async t => {
  const from = createRequire(resolve(process.env.DSH_RUNTIME, 'package.json'));
  const entry = from.resolve('@deepseek-ai/dsh-app-boot');
  const { evaluatePluginCompatibility, getDshRuntimeVersion } = await import(pathToFileURL(entry));
  assert.equal(getDshRuntimeVersion(), runtime);
  const mismatch = { ...info, engines: { dsh: '0.2.0' } };
  assert.equal(evaluatePluginCompatibility(info, {}, runtime), undefined);
  assert.equal(evaluatePluginCompatibility(mismatch, {}, runtime).exempted, false);
  assert.equal((await preflight((await inputs(t)).argv())).status, 'verified-local-only');
  const f = await inputs(t, sample({ artifact: archive(mismatch) }));
  assert.equal((await preflight(f.argv())).reason, 'compatibility');
});
