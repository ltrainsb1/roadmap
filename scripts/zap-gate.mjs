// The merge gate for the OWASP ZAP baseline scan in CI.
//   node scripts/zap-gate.mjs <report.json> <allow.json>
// Fails on every Medium or High alert (riskcode >= 2) whose plugin id is not in the allow-list. It also fails on an
// allow-list entry with no reason, or one that matches no alert in the report, so the list stays reviewed and short.
import { readFileSync } from 'node:fs';

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`zap-gate: cannot read ${path}: ${e.message}`);
    process.exit(1);
  }
}

const [reportPath, allowPath] = process.argv.slice(2);
if (!reportPath || !allowPath) {
  console.error('usage: node scripts/zap-gate.mjs <report.json> <allow.json>');
  process.exit(1);
}

const report = readJson(reportPath);
const allow = readJson(allowPath);
if (!Array.isArray(allow)) {
  console.error(`zap-gate: ${allowPath} must be an array of { pluginid, reason }`);
  process.exit(1);
}

// A scan that never reached the site (TLS failure, wrong host) leaves no site entry. That must not pass.
if (!Array.isArray(report.site) || report.site.length === 0) {
  console.error('zap-gate: the report has no site entry, so the scan reached nothing');
  process.exit(1);
}

const alerts = report.site.flatMap((site) => site.alerts ?? []);
const problems = [];

for (const entry of allow) {
  if (typeof entry?.reason !== 'string' || entry.reason.trim() === '') {
    problems.push(`allow-list entry ${entry?.pluginid} has no reason`);
  }
  if (!alerts.some((a) => String(a.pluginid) === String(entry?.pluginid))) {
    problems.push(`allow-list entry ${entry?.pluginid} matches no alert in the report; remove it`);
  }
}

const allowed = new Set(allow.map((e) => String(e?.pluginid)));
for (const a of alerts) {
  if (Number(a.riskcode) >= 2 && !allowed.has(String(a.pluginid))) {
    problems.push(`${a.riskdesc} ${a.pluginid} ${a.name}: ${a.instances?.[0]?.uri ?? '(no instance)'}`);
  }
}

if (problems.length > 0) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log(`zap-gate: ${alerts.length} alerts, none Medium or higher outside the allow-list`);
