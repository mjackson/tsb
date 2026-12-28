#!/usr/bin/env node
// Reproducible verification and benchmark runner against pinned real-world
// open-source TypeScript repositories (`tests/realworld-repos.json`).
//
// Usage:
//   node tools/realworld.mjs [--install] [--ci] [--tier 1|2|3] [--repo a,b]
//                            [--rounds 5] [--bin .cache/tsb] [--no-emit]
//                            [--fault] [--json out.json] [--markdown]

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const root = process.cwd();
const manifestPath = path.join(root, 'tests/realworld-repos.json');
const pendingPath = path.join(root, 'tests/realworld-pending.json');
const cacheDir = path.join(root, '.cache/realworld');

function parseArgs(argv) {
  const opts = {
    bin: fs.existsSync(path.join(root, '.cache/tsb'))
      ? path.join(root, '.cache/tsb')
      : path.join(root, 'tsb'),
    oracle: path.join(root, '.cache/oracle/node_modules/.bin/tsc'),
    install: false,
    ci: false,
    tier: null,
    repos: null,
    rounds: 1,
    emit: true,
    fault: false,
    record: false,
    json: null,
    markdown: false,
    timeoutMs: 30000,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--install') opts.install = true;
    else if (arg === '--ci') opts.ci = true;
    else if (arg === '--no-emit') opts.emit = false;
    else if (arg === '--fault') opts.fault = true;
    else if (arg === '--record') opts.record = true;
    else if (arg === '--markdown') opts.markdown = true;
    else if (arg === '--bin') opts.bin = path.resolve(argv[++i]);
    else if (arg === '--oracle') opts.oracle = path.resolve(argv[++i]);
    else if (arg === '--tier') opts.tier = Number(argv[++i]);
    else if (arg === '--repo') opts.repos = new Set(argv[++i].split(',').map(s => s.trim()).filter(Boolean));
    else if (arg === '--rounds') opts.rounds = Math.max(1, Number(argv[++i]));
    else if (arg === '--timeout') opts.timeoutMs = Math.max(1000, Number(argv[++i]));
    else if (arg === '--json') opts.json = path.resolve(argv[++i]);
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function runCmd(cmd, args, options = {}) {
  const t0 = performance.now();
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    ...options,
  });
  const ms = performance.now() - t0;
  return { ...res, ms };
}

function measureRssMiB(cmd, args, timeoutMs, env = process.env) {
  if (process.platform === 'darwin') {
    const r = runCmd('/usr/bin/time', ['-l', cmd, ...args], { timeout: timeoutMs, env });
    const text = (r.stderr || '') + '\n' + (r.stdout || '');
    const m = text.match(/(\d+)\s+maximum resident set size/);
    return m ? Number(m[1]) / (1024 * 1024) : null;
  }
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/time')) {
    const r = runCmd('/usr/bin/time', ['-v', cmd, ...args], { timeout: timeoutMs, env });
    const text = (r.stderr || '') + '\n' + (r.stdout || '');
    const m = text.match(/Maximum resident set size \(kbytes\):\s*(\d+)/);
    return m ? Number(m[1]) / 1024 : null;
  }
  return null;
}

function ensureRepo(entry) {
  const dir = path.join(cacheDir, entry.dir);
  fs.mkdirSync(cacheDir, { recursive: true });
  if (!fs.existsSync(path.join(dir, '.git'))) {
    console.error(`[install] cloning ${entry.repo} @ ${entry.sha.slice(0, 10)} -> ${entry.dir}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const args of [
      ['init', '-q'],
      ['remote', 'add', 'origin', entry.repo],
      ['fetch', '--depth', '1', 'origin', entry.sha],
      ['checkout', '-q', 'FETCH_HEAD'],
    ]) {
      const r = runCmd('git', args, { cwd: dir });
      if (r.status !== 0) {
        throw new Error(`git ${args.join(' ')} failed for ${entry.name}: ${r.stderr}`);
      }
    }
  }
  if (entry.install === 'npm' && !fs.existsSync(path.join(dir, 'node_modules'))) {
    console.error(`[install] npm install --ignore-scripts in ${entry.dir}`);
    const r = runCmd('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, timeout: 180000 });
    if (r.status !== 0) {
      throw new Error(`npm install failed for ${entry.name}: ${r.stderr}`);
    }
  } else if (entry.install === 'pnpm' && !fs.existsSync(path.join(dir, 'node_modules'))) {
    console.error(`[install] pnpm install --ignore-scripts in ${entry.dir}`);
    const r = runCmd('pnpm', ['install', '--ignore-scripts', '--frozen-lockfile'], { cwd: dir, timeout: 300000 });
    if (r.status !== 0) {
      throw new Error(`pnpm install failed for ${entry.name}: ${r.stderr}`);
    }
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stripAnsi(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function parseDiagSummary(res) {
  const out = stripAnsi((res.stdout || '') + '\n' + (res.stderr || ''));
  const errs = (out.match(/error TS\d+:/g) || []).length;
  const inc = (out.match(/incomplete:/g) || []).length;
  return { errs, inc, out };
}

function timeCheck(bin, tsconfig, extraArgs, rounds, timeoutMs) {
  const args = ['-p', tsconfig, '--noEmit', '--incremental', 'false', '--composite', 'false', ...extraArgs];
  const env = { ...process.env, TSB_NO_CACHE: '1' };
  const samples = [];
  let last = null;
  // Warmup when taking multi-round medians.
  if (rounds > 1) {
    last = runCmd(bin, args, { timeout: timeoutMs, env });
    if (last.signal || last.error) return { timedOut: true, samples: [last.ms], medianMs: last.ms, status: last.status, errs: 0, inc: 0 };
  }
  for (let i = 0; i < rounds; i++) {
    last = runCmd(bin, args, { timeout: timeoutMs, env });
    samples.push(last.ms);
    if (last.signal || last.error) {
      return { timedOut: true, samples, medianMs: median(samples), status: last.status, errs: 0, inc: 0 };
    }
  }
  const { errs, inc } = parseDiagSummary(last);
  const rssMiB = measureRssMiB(bin, args, timeoutMs, env);
  return {
    timedOut: false,
    samples,
    medianMs: median(samples),
    rssMiB,
    status: last.status,
    errs,
    inc,
  };
}

function countOutputs(dir) {
  let js = 0;
  let dts = 0;
  function walk(d) {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.d.ts') || e.name.endsWith('.d.mts') || e.name.endsWith('.d.cts')) dts++;
      else if (e.name.endsWith('.js') || e.name.endsWith('.mjs') || e.name.endsWith('.cjs')) js++;
    }
  }
  walk(dir);
  return { js, dts };
}

function parseJsonc(text) {
  let noComments = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      noComments += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      noComments += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      if (i < text.length) noComments += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      noComments += ch;
    }
  }
  let out = '';
  inString = false;
  escape = false;
  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j])) j++;
      if (noComments[j] === '}' || noComments[j] === ']') continue;
      out += ch;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out);
}

function readTsconfigCustomConditions(tsconfigPath, seen = new Set()) {
  const abs = path.resolve(tsconfigPath);
  if (seen.has(abs) || !fs.existsSync(abs)) return null;
  seen.add(abs);
  let cfg;
  try {
    cfg = parseJsonc(fs.readFileSync(abs, 'utf8'));
  } catch {
    return null;
  }
  const own = cfg?.compilerOptions?.customConditions;
  if (Array.isArray(own) && own.length > 0) return own;
  const exts = typeof cfg?.extends === 'string' ? [cfg.extends] : Array.isArray(cfg?.extends) ? cfg.extends : [];
  for (let i = exts.length - 1; i >= 0; i--) {
    const ext = exts[i];
    if (typeof ext !== 'string') continue;
    const base = path.resolve(path.dirname(abs), ext);
    const candidate = fs.existsSync(base) && fs.statSync(base).isFile()
      ? base
      : fs.existsSync(base + '.json')
        ? base + '.json'
        : null;
    if (candidate) {
      const inherited = readTsconfigCustomConditions(candidate, seen);
      if (inherited) return inherited;
    }
  }
  return null;
}

function verifyEmit(entry, tsconfig, tsbBin, tsgoBin, timeoutMs) {
  if (!entry.emit) return null;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `tsb-rw-${entry.name}-`));
  const outDir = path.join(tmpDir, 'out');
  try {
    const args = ['-p', tsconfig, '--outDir', outDir, ...(entry.emit.args || [])];
    const res = runCmd(tsbBin, args, { timeout: timeoutMs });
    const counts = countOutputs(outDir);
    const result = {
      status: res.status,
      jsFiles: counts.js,
      dtsFiles: counts.dts,
      consumerPass: null,
      consumerErrors: null,
      runtimePass: null,
      runtimeError: null,
    };
    if (entry.emit.entryDts) {
      const dtsPath = path.join(outDir, entry.emit.entryDts);
      if (fs.existsSync(dtsPath)) {
        const consumerDir = path.join(tmpDir, 'consumer');
        fs.mkdirSync(consumerDir, { recursive: true });
        const repoDir = path.join(cacheDir, entry.dir);
        const tsconfigDir = path.dirname(tsconfig);
        const nodeModulesSrc = fs.existsSync(path.join(tsconfigDir, 'node_modules'))
          ? path.join(tsconfigDir, 'node_modules')
          : fs.existsSync(path.join(repoDir, 'node_modules'))
            ? path.join(repoDir, 'node_modules')
            : null;
        const linkedNodeModules = path.join(tmpDir, 'node_modules');
        let createdNodeModulesLink = false;
        if (nodeModulesSrc && !fs.existsSync(linkedNodeModules)) {
          fs.symlinkSync(nodeModulesSrc, linkedNodeModules, process.platform === 'win32' ? 'junction' : 'dir');
          createdNodeModulesLink = true;
        }
        try {
          const importPath = dtsPath.replace(/\.d\.ts$/, '.js');
          fs.writeFileSync(
            path.join(consumerDir, 'consumer.ts'),
            `import * as Mod from ${JSON.stringify(importPath)};\nexport type ExportKeys = keyof typeof Mod;\n`,
          );
          const customConditions = entry.emit.customConditions || readTsconfigCustomConditions(tsconfig);
          const consumerCompilerOptions = {
            target: 'esnext',
            module: 'esnext',
            moduleResolution: 'bundler',
            strict: true,
            skipLibCheck: false,
            noEmit: true,
            ...(customConditions ? { customConditions } : {}),
          };
          fs.writeFileSync(
            path.join(consumerDir, 'tsconfig.json'),
            JSON.stringify({
              compilerOptions: consumerCompilerOptions,
              include: ['consumer.ts'],
            }),
          );
          const c = runCmd(tsgoBin, ['-p', path.join(consumerDir, 'tsconfig.json')], { timeout: timeoutMs });
          const { errs, out } = parseDiagSummary(c);
          result.consumerPass = c.status === 0;
          result.consumerErrors = errs;
          if (c.status !== 0) result.consumerSample = out.split('\n').find(l => /error TS\d+:/.test(l)) || out.slice(0, 120);
        } finally {
          if (createdNodeModulesLink) fs.unlinkSync(linkedNodeModules);
        }
      } else {
        result.consumerPass = false;
        result.consumerErrors = -1;
      }
    }
    if (entry.emit.entryJs && entry.emit.runtimeScript) {
      const jsPath = path.join(outDir, entry.emit.entryJs);
      if (fs.existsSync(jsPath)) {
        const runner = path.join(tmpDir, 'run.mjs');
        fs.writeFileSync(runner, `const ENTRY = ${JSON.stringify(jsPath)};\n${entry.emit.runtimeScript}\n`);
        const r = runCmd(process.execPath, [runner], { timeout: 15000 });
        result.runtimePass = r.status === 0;
        if (r.status !== 0) result.runtimeError = (r.stderr || r.stdout || '').trim().slice(0, 200);
      } else {
        result.runtimePass = false;
        result.runtimeError = `Missing emitted entry ${entry.emit.entryJs}`;
      }
    }
    return result;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function verifyFault(entry, tsconfig, tsbBin, tsgoBin, timeoutMs) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `tsb-fault-${entry.name}-`));
  try {
    const faultFile = path.join(tmpDir, 'fault.ts');
    fs.writeFileSync(faultFile, 'export const __tsb_injected_fault: number = "not_a_number";\n');
    const faultConfig = path.join(tmpDir, 'tsconfig.json');
    fs.writeFileSync(
      faultConfig,
      JSON.stringify({
        extends: path.resolve(tsconfig),
        compilerOptions: {
          rootDir: '.',
          module: 'esnext',
          moduleResolution: 'bundler',
          composite: false,
          incremental: false,
          declaration: false,
          declarationMap: false,
          isolatedDeclarations: false,
          emitDeclarationOnly: false,
          noEmit: true,
          types: [],
        },
        files: [faultFile],
        include: [],
        exclude: [],
      }),
    );
    const rTsb = runCmd(tsbBin, ['-p', faultConfig, '--noEmit'], { timeout: timeoutMs });
    const rTsgo = runCmd(tsgoBin, ['-p', faultConfig, '--noEmit'], { timeout: timeoutMs });
    const tsbCaught = /error TS2322:/.test(stripAnsi((rTsb.stdout || '') + (rTsb.stderr || '')));
    const tsgoCaught = /error TS2322:/.test(stripAnsi((rTsgo.stdout || '') + (rTsgo.stderr || '')));
    return { tsbCaught, tsgoCaught, ok: tsbCaught && tsgoCaught };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function formatMarkdown(results) {
  const lines = [
    '| Repo | Tier | `tsb` ms | `tsgo` ms | Speedup | `tsb` RSS | `tsgo` RSS | `tsb` errs | `tsgo` errs | Emit / Runtime / `.d.ts` |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const r of results) {
    const speedup = r.tsb.timedOut || r.tsgo.timedOut ? 'timeout' : `${(r.tsgo.medianMs / r.tsb.medianMs).toFixed(2)}×`;
    const tsbRss = r.tsb.rssMiB != null ? `${r.tsb.rssMiB.toFixed(1)} MiB` : '-';
    const tsgoRss = r.tsgo.rssMiB != null ? `${r.tsgo.rssMiB.toFixed(1)} MiB` : '-';
    const notes = [];
    if (r.emit) {
      notes.push(`${r.emit.jsFiles}js/${r.emit.dtsFiles}dts`);
      if (r.emit.consumerPass === true) notes.push('tsgo .d.ts PASS');
      if (r.emit.runtimePass === true) notes.push('Node PASS');
    }
    if (r.fault) {
      notes.push(r.fault.ok ? 'fault TS2322 PASS' : 'fault FAIL');
    }
    lines.push(
      `| \`${r.name}\` | ${r.tier} | ${r.tsb.medianMs.toFixed(1)} | ${r.tsgo.medianMs.toFixed(1)} | **${speedup}** | ${tsbRss} | ${tsgoRss} | ${r.tsb.errs} | ${r.tsgo.errs} | ${notes.join(', ') || 'check'} |`,
    );
  }
  return lines.join('\n');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  let entries = manifest.repos;
  if (opts.ci) entries = entries.filter(e => e.ci);
  if (opts.tier != null) entries = entries.filter(e => e.tier === opts.tier);
  if (opts.repos) entries = entries.filter(e => opts.repos.has(e.name));
  if (entries.length === 0) {
    console.error('No matching repositories in tests/realworld-repos.json');
    process.exit(1);
  }

  if (!fs.existsSync(opts.bin)) throw new Error(`tsb binary not found: ${opts.bin}`);
  if (!fs.existsSync(opts.oracle)) throw new Error(`tsgo oracle not found: ${opts.oracle}`);

  const priorPending = fs.existsSync(pendingPath) ? JSON.parse(fs.readFileSync(pendingPath, 'utf8')) : null;
  const nextPending = priorPending
    ? { target: manifest.target, repos: { ...priorPending.repos } }
    : { target: manifest.target, repos: {} };

  const results = [];
  let failures = 0;
  let improved = 0;

  for (const entry of entries) {
    if (opts.install) ensureRepo(entry);
    const repoDir = path.join(cacheDir, entry.dir);
    const tsconfig = path.join(repoDir, entry.tsconfig);
    if (!fs.existsSync(tsconfig)) {
      console.error(`[skip] ${entry.name}: missing ${tsconfig} (run with --install)`);
      failures++;
      continue;
    }

    const tsconfigDir = path.dirname(tsconfig);
    const checkArgs = (entry.checkArgs || []).map(a => a.replace(/\$\{tsconfigDir\}/g, tsconfigDir));
    const tsb = timeCheck(opts.bin, tsconfig, checkArgs, opts.rounds, opts.timeoutMs);
    const tsgo = timeCheck(opts.oracle, tsconfig, checkArgs, opts.rounds, opts.timeoutMs);
    const emit = opts.emit ? verifyEmit(entry, tsconfig, opts.bin, opts.oracle, opts.timeoutMs) : null;
    const fault = opts.fault ? verifyFault(entry, tsconfig, opts.bin, opts.oracle, opts.timeoutMs) : null;

    const record = {
      name: entry.name,
      tier: entry.tier,
      sha: entry.sha,
      tsconfig: entry.tsconfig,
      tsb,
      tsgo,
      speedup: tsgo.medianMs / tsb.medianMs,
      emit,
      fault,
    };
    results.push(record);

    const crashed = tsb.timedOut || (tsb.status !== 0 && tsb.status !== 2 && tsb.status !== 3);
    const emitBad =
      emit != null &&
      Boolean(
        (entry.emit.entryJs && emit.jsFiles === 0) ||
          (entry.emit.entryDts && emit.dtsFiles === 0) ||
          (entry.emit.expectConsumerPass && emit.consumerPass !== true) ||
          (entry.emit.runtimeScript && emit.runtimePass !== true),
      );
    const faultBad = fault != null && !fault.ok;
    const prevCap = priorPending?.repos?.[entry.name];
    const errRegressed = prevCap != null && tsb.errs > prevCap.tsbErrs;
    const errImproved = prevCap != null && tsb.errs < prevCap.tsbErrs;
    if (errImproved) improved++;
    if (opts.record && !crashed && !errRegressed) {
      nextPending.repos[entry.name] = {
        tsbErrs: tsb.errs,
        tsgoErrs: tsgo.errs,
      };
    }
    if (crashed || emitBad || faultBad || errRegressed) {
      failures++;
      console.error(
        `[FAIL] ${entry.name}: crashed=${crashed} (status=${tsb.status}, timedOut=${tsb.timedOut}) emitBad=${emitBad} faultBad=${faultBad} errRegressed=${errRegressed}${errRegressed ? ` (${prevCap.tsbErrs}->${tsb.errs})` : ''}`,
      );
      if (emit?.consumerSample) console.error(`       consumerSample: ${emit.consumerSample}`);
      if (emit?.runtimeError) console.error(`       runtimeError: ${emit.runtimeError}`);
    } else {
      const ratio = `${record.speedup.toFixed(2)}x`;
      const rss = tsb.rssMiB != null && tsgo.rssMiB != null
        ? ` rss=${tsb.rssMiB.toFixed(1)}/${tsgo.rssMiB.toFixed(1)}MiB`
        : '';
      const extra = [];
      if (emit) extra.push(`emit=${emit.jsFiles}js/${emit.dtsFiles}dts`);
      if (emit?.consumerPass === true) extra.push('dts-consumer=PASS');
      if (emit?.runtimePass === true) extra.push('runtime=PASS');
      if (fault?.ok) extra.push('fault=PASS');
      if (errImproved) extra.push(`improved:${prevCap.tsbErrs}->${tsb.errs}`);
      console.log(
        `[OK] ${entry.name.padEnd(20)} tsb=${tsb.medianMs.toFixed(1).padStart(7)}ms tsgo=${tsgo.medianMs.toFixed(1).padStart(7)}ms (${ratio.padStart(6)})${rss} errs=${tsb.errs}/${tsgo.errs} ${extra.join(' ')}`,
      );
    }
  }

  if (opts.markdown) {
    console.log('\n' + formatMarkdown(results));
  }
  if (opts.json) {
    fs.writeFileSync(opts.json, JSON.stringify({ target: manifest.target, rounds: opts.rounds, results }, null, 2));
  }
  if (opts.record && failures === 0) {
    fs.writeFileSync(pendingPath, JSON.stringify(nextPending, null, 2) + '\n');
    console.log(`Recorded monotonic error caps in ${path.relative(root, pendingPath)}.`);
  } else if (improved > 0) {
    console.log(`${improved} repo(s) reduced error counts — run with --record to lock in improvements.`);
  }
  console.log(`\nChecked ${results.length}/${entries.length} real-world repositories (${failures} failures).`);
  if (failures > 0) process.exit(1);
}

main();
