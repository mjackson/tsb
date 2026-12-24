#!/usr/bin/env node
// Pareto triage & clustering analyzer across tsb's compatibility suites
// (corpus-semantics, corpus front-end, emit, declarations, and real-world repos).
//
// Usage:
//   node tools/triage.mjs                     # full Pareto summary from cached reports
//   node tools/triage.mjs --realworld         # also collect & cluster live realworld errors
//   node tools/triage.mjs --incomplete        # group all incomplete ('I') fixtures by reason
//   node tools/triage.mjs --cluster NONE->2322 --limit 25
//   node tools/triage.mjs --suite conformance/es6
//   node tools/triage.mjs --code 2322         # show all mismatches involving TS2322

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const opt = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const showRealworld = flag('--realworld');
const showIncomplete = flag('--incomplete');
const clusterFilter = opt('--cluster');
const suiteFilter = opt('--suite');
const codeFilter = opt('--code');
const limit = Number(opt('--limit') ?? 25);

function extractCode(line) {
  if (!line) return 'NONE';
  const m = line.match(/^(?:error|syntax)\s+(\d+)/);
  return m ? m[1] : line.split(' ')[0];
}

function clusterKey(m) {
  if (m.code === 'I') return `INCOMPLETE:${(m.detail || 'unknown').split('\n')[0].slice(0, 60)}`;
  if (m.code === '!') return `CRASH:${(m.detail || 'unknown').slice(0, 60)}`;
  if (m.diagDiff) {
    const w = extractCode(m.diagDiff.want);
    const g = extractCode(m.diagDiff.got);
    if (w === g) return `${w}:span/order`;
    return `${w}->${g}`;
  }
  if (m.typeDiff) {
    const w = (m.typeDiff.want || 'NONE').replace(/^[^=]+=\s*/, '').slice(0, 24);
    const g = (m.typeDiff.got || 'NONE').replace(/^[^=]+=\s*/, '').slice(0, 24);
    return `TYPE:${w} != ${g}`;
  }
  return `OTHER:${m.code}`;
}

function bump(map, key, item) {
  let entry = map.get(key);
  if (!entry) {
    entry = { count: 0, items: [] };
    map.set(key, entry);
  }
  entry.count++;
  if (entry.items.length < limit) entry.items.push(item);
}

function stripAnsi(s) {
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

const csPath = path.join(root, '.cache/corpus-semantics/latest.json');
if (!fs.existsSync(csPath)) {
  console.error('Missing .cache/corpus-semantics/latest.json. Run `make corpus-semantics` first.');
  process.exit(1);
}

const cs = JSON.parse(fs.readFileSync(csPath, 'utf8'));
const totalRemaining = (cs.totals?.checked ?? 0) - (cs.totals?.matched ?? 0);
let mismatches = cs.sampleMismatches || [];
const truncated = mismatches.length < totalRemaining;
if (suiteFilter) {
  mismatches = mismatches.filter(m => m.path.startsWith(suiteFilter));
}

if (clusterFilter) {
  const hits = mismatches.filter(m => clusterKey(m) === clusterFilter);
  console.log(`Cluster "${clusterFilter}": ${hits.length} fixtures${truncated ? ' (from truncated report; re-run make corpus-semantics for full capture)' : ''}`);
  for (const m of hits.slice(0, limit)) {
    const d = m.diagDiff ? `want=${m.diagDiff.want ?? 'NONE'} | got=${m.diagDiff.got ?? 'NONE'}`
      : m.typeDiff ? `want=${m.typeDiff.want ?? 'NONE'} | got=${m.typeDiff.got ?? 'NONE'}`
      : m.detail ?? '';
    console.log(`  [${m.code}] ${m.path}  (${d})`);
  }
  process.exit(0);
}

if (codeFilter) {
  const hits = mismatches.filter(m => {
    if (!m.diagDiff) return false;
    return extractCode(m.diagDiff.want) === codeFilter || extractCode(m.diagDiff.got) === codeFilter;
  });
  const sub = new Map();
  for (const m of hits) bump(sub, clusterKey(m), m);
  console.log(`Mismatches involving TS${codeFilter}: ${hits.length}`);
  for (const [k, v] of [...sub.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, limit)) {
    console.log(`  ${k.padEnd(28)} ${String(v.count).padStart(5)}  e.g. ${v.items[0].path}`);
  }
  process.exit(0);
}

if (showIncomplete) {
  const inc = new Map();
  for (const m of mismatches) {
    if (m.code !== 'I') continue;
    const reason = (m.detail || 'unknown').trim().split('\n')[0];
    bump(inc, reason, m);
  }
  const totalInc = [...inc.values()].reduce((a, b) => a + b.count, 0);
  console.log(`Incomplete ('I') breakdown (${totalInc} fixtures${truncated ? ', truncated' : ''}):`);
  for (const [reason, v] of [...inc.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, limit)) {
    console.log(`  ${String(v.count).padStart(4)}  ${reason}`);
    for (const ex of v.items.slice(0, 3)) console.log(`          - ${ex.path}`);
  }
  process.exit(0);
}

// 1. Corpus-semantics overview
console.log('=== Corpus Semantics Overview ===');
console.log(`Checked: ${cs.totals.checked}  Matched: ${cs.totals.matched} (${((100 * cs.totals.matched) / cs.totals.checked).toFixed(1)}%)  Remaining: ${totalRemaining}  Captured: ${mismatches.length}${truncated ? ' [TRUNCATED: re-run make corpus-semantics]' : ''}`);
const byCode = { D: 0, T: 0, X: 0, I: 0, '!': 0 };
const diagClusters = new Map();
const incClusters = new Map();
const typeOnlyClusters = new Map();

for (const m of mismatches) {
  byCode[m.code] = (byCode[m.code] || 0) + 1;
  if (m.code === 'I') {
    bump(incClusters, (m.detail || 'unknown').trim().split('\n')[0], m);
  } else if (m.diagDiff) {
    bump(diagClusters, clusterKey(m), m);
  } else if (m.typeDiff) {
    bump(typeOnlyClusters, clusterKey(m), m);
  }
}
console.log('By mismatch kind:', byCode);

console.log(`\n=== Top ${limit} Diagnostic Mismatch Clusters (want -> got) ===`);
for (const [k, v] of [...diagClusters.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, limit)) {
  console.log(`  ${k.padEnd(26)} ${String(v.count).padStart(5)}  e.g. ${v.items[0].path}`);
}

console.log('\n=== Top 15 Incomplete ("I") Reasons ===');
for (const [k, v] of [...incClusters.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 15)) {
  console.log(`  ${String(v.count).padStart(5)}  ${k.slice(0, 72)}  (e.g. ${v.items[0].path})`);
}

console.log('\n=== Top 15 Type-Only ("T") Mismatch Clusters ===');
for (const [k, v] of [...typeOnlyClusters.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 15)) {
  console.log(`  ${String(v.count).padStart(5)}  ${k}  (e.g. ${v.items[0].path})`);
}

// 2. Front-end corpus pending summary
const cpPath = path.join(root, 'tests/corpus-pending.json');
if (fs.existsSync(cpPath)) {
  const cp = JSON.parse(fs.readFileSync(cpPath, 'utf8')).pending || {};
  let hasP = 0, hasB = 0, hasX = 0, hasL = 0;
  for (const code of Object.values(cp)) {
    if (code.includes('X')) hasX++;
    else if (code.includes('P') && code.includes('B')) hasX++;
    else if (code.includes('P')) hasP++;
    else if (code.includes('B')) hasB++;
    else if (code.includes('L')) hasL++;
  }
  console.log(`\n=== Front-end Corpus Pending (${Object.keys(cp).length} fixtures) ===`);
  console.log(`  Parse-only (P): ${hasP}  Bind-only (B): ${hasB}  Both (X): ${hasX}  Limits (L): ${hasL}`);
}

// 3. Emit & declaration pending summaries
for (const [label, rel] of [['JS Emit', 'tests/emit-pending.json'], ['Declarations', 'tests/declarations-pending.json']]) {
  const p = path.join(root, rel);
  if (!fs.existsSync(p)) continue;
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  const entries = data.pending || data;
  const counts = {};
  for (const v of Object.values(entries)) {
    const k = typeof v === 'string' ? v : (v?.status || v?.code || JSON.stringify(v));
    counts[k] = (counts[k] || 0) + 1;
  }
  console.log(`\n=== ${label} Pending (${Object.keys(entries).length} entries) ===`);
  console.log(' ', counts);
}

// 4. Optional live real-world repo error clustering
if (showRealworld) {
  const rwManifest = JSON.parse(fs.readFileSync(path.join(root, 'tests/realworld-repos.json'), 'utf8'));
  const tsbBin = path.join(root, 'tsb');
  const codeTotals = new Map();
  const repoSummaries = [];
  console.log('\n=== Real-World Repo Diagnostic Clustering ===');
  for (const entry of rwManifest.repos) {
    const tsconfig = path.join(root, '.cache/realworld', entry.dir, entry.tsconfig);
    if (!fs.existsSync(tsconfig)) continue;
    const tsconfigDir = path.dirname(tsconfig);
    const extra = (entry.checkArgs || []).map(a => a.replace(/\$\{tsconfigDir\}/g, tsconfigDir));
    const r = spawnSync(tsbBin, ['-p', tsconfig, '--noEmit', '--incremental', 'false', '--composite', 'false', ...extra], {
      encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, timeout: 30000,
    });
    const out = stripAnsi((r.stdout || '') + '\n' + (r.stderr || ''));
    const repoCodes = new Map();
    let total = 0;
    for (const m of out.matchAll(/error (TS\d+):/g)) {
      total++;
      const c = m[1];
      repoCodes.set(c, (repoCodes.get(c) || 0) + 1);
      codeTotals.set(c, (codeTotals.get(c) || 0) + 1);
    }
    const top3 = [...repoCodes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, n]) => `${c}:${n}`).join(', ');
    repoSummaries.push({ name: entry.name, tier: entry.tier, total, top3 });
    console.log(`  ${entry.name.padEnd(20)} (T${entry.tier})  ${String(total).padStart(6)} errs   [${top3}]`);
  }
  console.log('\nTop error codes across all installed real-world repos:');
  for (const [c, n] of [...codeTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
    console.log(`  ${c.padEnd(10)} ${String(n).padStart(7)}`);
  }
}
