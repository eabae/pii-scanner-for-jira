const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { buildSamples } = require('../scripts/make-demo-samples');
const { verifyAll } = require('../scripts/verify-demo-samples');

const DEMO_DIR = path.join(__dirname, '..', 'samples', 'demo');

describe('demo samples (samples/demo)', () => {
  it('committed files match the generator output byte for byte', async () => {
    for (const s of await buildSamples()) {
      const onDisk = fs.readFileSync(path.join(DEMO_DIR, s.file));
      assert.ok(onDisk.equals(s.buffer), `${s.file} differs: run scripts/make-demo-samples.js`);
      assert.ok(s.buffer.length < 64 * 1024, `${s.file} should stay small`);
    }
  });

  it('real parsers + scanner give the expected counts per type', async () => {
    for (const r of await verifyAll()) {
      if (r.expected === null) {
        assert.ok(r.error, `${r.file} should be unscannable`);
        if (r.expectedError) assert.strictEqual(r.error, r.expectedError, r.file);
      } else {
        assert.strictEqual(r.error, null, `${r.file}: ${r.error}`);
        assert.deepStrictEqual(r.counts, r.expected, r.file);
      }
    }
  });
});
