import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const gate = fileURLToPath(new URL('./zap-gate.mjs', import.meta.url));

const alert = (pluginid, riskcode, name, uri = 'https://localhost/a') => ({
  pluginid,
  riskcode: String(riskcode),
  riskdesc: `${['Informational', 'Low', 'Medium', 'High'][riskcode]} (Medium)`,
  name,
  instances: [{ uri }, { uri: 'https://localhost/other' }],
});
const report = (...alerts) => ({ '@programName': 'ZAP', site: [{ '@name': 'https://localhost', alerts }] });

function run(reportJson, allow = []) {
  const dir = mkdtempSync(join(tmpdir(), 'zap-gate-'));
  const r = join(dir, 'zap.json');
  const a = join(dir, 'allow.json');
  writeFileSync(r, JSON.stringify(reportJson));
  writeFileSync(a, JSON.stringify(allow));
  const res = spawnSync(process.execPath, [gate, r, a], { encoding: 'utf8' });
  return { code: res.status, out: res.stdout + res.stderr };
}

test('ZAP gate: a Medium alert fails', () => {
  const { code, out } = run(report(alert('10038', 2, 'Content Security Policy (CSP) Header Not Set')));
  assert.equal(code, 1);
  assert.match(out, /Medium \(Medium\) 10038 Content Security Policy \(CSP\) Header Not Set: https:\/\/localhost\/a/);
  assert.doesNotMatch(out, /other/);
});

test('ZAP gate: a Low alert passes', () => {
  assert.equal(run(report(alert('10063', 1, 'Permissions Policy Header Not Set'))).code, 0);
});

test('ZAP gate: an allowed Medium passes', () => {
  const { code } = run(report(alert('10055', 2, 'CSP: style-src')), [{ pluginid: '10055', reason: 'Reviewed: wrong for this app.' }]);
  assert.equal(code, 0);
});

test('ZAP gate: an allow-list entry without a reason fails', () => {
  for (const reason of ['', '   ', undefined]) {
    const { code, out } = run(report(alert('10055', 2, 'CSP')), [{ pluginid: '10055', reason }]);
    assert.equal(code, 1);
    assert.match(out, /10055.*reason/);
  }
});

test('ZAP gate: an allow-list entry that matches nothing fails', () => {
  const { code, out } = run(report(alert('10063', 1, 'Low one')), [{ pluginid: '99999', reason: 'Stale.' }]);
  assert.equal(code, 1);
  assert.match(out, /99999.*matches no alert/);
});

test('ZAP gate: an empty report passes', () => {
  assert.equal(run({ site: [] }).code, 0);
  assert.equal(run(report()).code, 0);
});
