import { diagnose } from './lib/report.mjs'

const args = process.argv.slice(2)
const dummy = args.length === 2 && args[1] === '--fixture=sdl-dummy'
if (args[0] !== '--check' || !(args.length === 1 || dummy)) {
  console.error('node check.mjs --check [--fixture=sdl-dummy]')
  process.exitCode = 64
} else {
  // Diagnostic only. Never return a usable seat or a successful readiness code.
  const report = diagnose(process.platform, process.env.DSH_MODULES)
  process.exitCode = 2
  if (dummy) {
    const control = new AbortController()
    const cancel = () => control.abort()
    process.once('SIGINT', cancel)
    process.once('SIGTERM', cancel)
    try {
      const { verifyDummy } = await import('./lib/dummy.mjs')
      report.inProcessOnly = await verifyDummy(control.signal)
      if (!report.inProcessOnly.result.text?.postconditionVerified) process.exitCode = 3
    } catch (e) {
      report.inProcessOnly = { status: e.message === 'unsupported-fixture' ? 'unsupported-fixture' :
        e.message === 'fixture-release-unconfirmed' ? 'unavailable-or-release-unconfirmed' :
          control.signal.aborted ? 'cancelled' : 'unverified' }
      process.exitCode = control.signal.aborted ? 130 : 3
    } finally {
      process.off('SIGINT', cancel)
      process.off('SIGTERM', cancel)
    }
  }
  console.log(JSON.stringify(report, null, 2))
}
