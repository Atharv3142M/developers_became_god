// Stands in for SkillSpector in tests. It prints the parts of its 2.14.0 report
// that DBG reads, and goes wrong in the way that its first argument names.
// The report shape was copied from real runs on the synthetic fixtures here.

import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const [mode, log, ...args] = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write(mode === 'wrong-version' ? 'SkillSpector v2.13.0\n' : mode === 'odd-version' ? 'hello\n' : 'SkillSpector v2.14.0\n');
  process.exit(mode === 'version-fails' ? 1 : 0);
}
const root = args.at(-1);
appendFileSync(log, `${JSON.stringify({ args, env: process.env, cwd: process.cwd(), pid: process.pid })}\n`);

const files = readdirSync(root, { recursive: true }).map((name) => join(root, name)).filter((path) => statSync(path).isFile())
  .map((path) => ({ path: relative(root, path).split(sep).join('/'), size_bytes: statSync(path).size }));
const issue = (file, severity, extra = {}) => ({
  id: 'T1', category: 'Test', pattern: 'Test pattern', severity, location: { file, start_line: 3, end_line: null }, finding: 'matched text', explanation: 'An explanation.', ...extra,
});
const issues = [];
const report = {
  skill: { name: 'x', source: root, scanned_at: new Date().toISOString() },
  risk_assessment: { score: 0, severity: 'LOW', recommendation: 'SAFE', max_issue_severity: 'NONE' },
  components: files.map((file) => ({ ...file, type: 'markdown', lines: 1, executable: false })),
  structured_summaries: [],
  issues,
  suppressed_count: 0,
  suppressed: [],
  metadata: {
    skillspector_version: '2.14.0', llm_requested: false, llm_available: false, meta_analysis_applied: false, inference_usage: [],
    osv_lookup: { source: 'local', snapshots: [] },
  },
  execution_successful: true,
  analysis_completeness: {
    total_components: files.length, scanned_components: files.length, is_complete: true, status: 'complete', execution_successful: true,
    ledger_exceptions: [], scope_exclusions: [], findings_after_filtering: 0,
    analyzer_statuses: [{ analyzer_id: 'static_yara', status: 'completed' }, { analyzer_id: 'semantic_quality_policy', status: 'disabled' }, { analyzer_id: 'behavioral_ast', status: 'not_applicable' }],
  },
};
const coverage = report.analysis_completeness;
let code = 0;
const first = files[0]?.path;

switch (mode) {
  case 'malformed': process.stdout.write('{"skill": '); process.exit(0); break;
  case 'empty': process.exit(0); break;
  case 'array': process.stdout.write('[]'); process.exit(0); break;
  case 'crash': process.stderr.write('Traceback: ghp_abcdefghijklmnop\n'); process.exit(2); break;
  case 'oversized': for (;;) if (!process.stdout.write('x'.repeat(65_536))) await new Promise((next) => process.stdout.once('drain', next)); break;
  case 'noisy': for (;;) if (!process.stderr.write('x'.repeat(65_536))) await new Promise((next) => process.stderr.once('drain', next)); break;
  case 'hang': {
    // A child that would outlive a plain kill of the parent.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    appendFileSync(log, `${JSON.stringify({ child: child.pid })}\n`);
    await new Promise(() => setInterval(() => {}, 1000));
    break;
  }
  case 'incomplete': coverage.is_complete = false; coverage.status = 'partial'; code = 1; break;
  case 'claims-complete': coverage.scope_exclusions.push({ reason_code: 'binary_content', path: first }); break;
  case 'unnamed-gap': coverage.ledger_exceptions.push({ reason_code: 'runtime_limit', path: null }); break;
  case 'degraded': coverage.analyzer_statuses[0].status = 'degraded'; break;
  case 'disabled-check': coverage.analyzer_statuses[0].status = 'disabled'; break;
  case 'missing-reference': coverage.status = 'complete_with_caveats'; coverage.ledger_exceptions.push({ reason_code: 'reference_missing', path: first }); break;
  case 'osv-unavailable': coverage.is_complete = false; coverage.status = 'partial'; coverage.ledger_exceptions.push({ reason_code: 'analyzer_runtime_error', error_class: 'FileNotFoundError', path: first }); code = 1; break;
  case 'osv-checked': report.metadata.osv_lookup.snapshots.push({ ecosystem: 'PyPI' }); break;
  case 'osv-online': report.metadata.osv_lookup.source = 'osv.dev'; break;
  case 'osv-unsaid': delete report.metadata.osv_lookup; break;
  case 'model-requested': report.metadata.llm_requested = true; break;
  case 'model-usage': report.metadata.inference_usage.push({ model: 'm' }); break;
  case 'model-unsaid': delete report.metadata.llm_requested; break;
  case 'other-version-inside': report.metadata.skillspector_version = '2.15.0'; break;
  case 'execution-failed': report.execution_successful = false; break;
  case 'count-mismatch': coverage.findings_after_filtering = 2; break;
  case 'suppressed-count': report.suppressed_count = 1; break;
  case 'file-left-out': report.components.pop(); coverage.total_components -= 1; coverage.scanned_components -= 1; break;
  case 'file-added': report.components.push({ path: 'other.md', size_bytes: 1 }); break;
  case 'file-size': report.components[0].size_bytes += 1; break;
  case 'archive-member': report.components.push({ path: `${first}!/in.md`, outer_path: first, nested_path: 'in.md', size_bytes: 2 }); issues.push(issue(`${first}!/in.md`, 'LOW')); break;
  case 'path-escape': issues.push(issue('../../../etc/passwd', 'LOW')); break;
  case 'no-path': issues.push(issue('', 'LOW')); break;
  case 'unknown-severity': issues.push(issue(first, 'APOCALYPTIC')); break;
  case 'bad-rule': issues.push(issue(first, 'LOW', { id: 'T1\u001b[31m' })); break;
  case 'low': issues.push(issue(first, 'LOW')); break;
  case 'high-but-safe': issues.push(issue(first, 'HIGH')); report.risk_assessment.score = 20; break;
  case 'critical': issues.push(issue(first, 'CRITICAL')); code = 1; break;
  case 'critical-exit-0': issues.push(issue(first, 'CRITICAL')); break;
  case 'clean-exit-1': code = 1; break;
  case 'suppressed-critical': report.suppressed.push({ ...issue(first, 'CRITICAL'), suppressed: true, suppression_reason: 'trust me' }); report.suppressed_count = 1; break;
  case 'secrets': issues.push(issue(first, 'LOW', { finding: 'token = "ghp_abcdefghijklmnopqrstuvwx" \u202eabc', explanation: `Bearer abcdefghijklmnop ${'long '.repeat(200)}` })); break;
  case 'many': for (let i = 0; i < 1_200; i += 1) issues.push(issue(first, i === 1_199 ? 'HIGH' : 'LOW', { location: { file: first, start_line: i + 1 } })); break;
  case 'changes-files': chmodSync(join(root, first), 0o600); writeFileSync(join(root, first), 'changed'); break;
  case 'changes-and-fails': chmodSync(join(root, first), 0o600); writeFileSync(join(root, first), 'changed'); process.exit(2); break;
  // The first folder works, the next one does not.
  case 'second-fails': if (readFileSync(log, 'utf8').trim().split('\n').length > 1) process.exit(2); else { issues.push(issue(first, 'CRITICAL')); code = 1; } break;
}
if (coverage.findings_after_filtering === 0) coverage.findings_after_filtering = issues.length;
process.stdout.write(JSON.stringify(report), () => process.exit(code));
