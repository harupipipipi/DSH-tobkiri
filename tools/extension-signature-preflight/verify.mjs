import { preflight, usage } from './lib/check.mjs';

if (process.argv.length === 3 && process.argv[2] === '--help') {
  console.log(usage);
} else {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  const report = await preflight(process.argv.slice(2), controller.signal);
  process.off('SIGINT', cancel);
  process.off('SIGTERM', cancel);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.status === 'verified-local-only' ? 0 : report.status === 'cancelled' ? 130 :
    report.reason === 'usage' ? 2 : 1;
}
