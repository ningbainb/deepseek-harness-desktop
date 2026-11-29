// Loaded only by the isolated source E2E via NODE_OPTIONS. Observe launch arguments at
// the native spawn boundary and persist only fixed event names in the test directory.
const { appendFileSync } = require('node:fs')
const { ChildProcess } = require('node:child_process')
const { channel } = require('node:diagnostics_channel')
if (process.argv.some(arg => /runtime-launcher\.mjs$/u.test(arg))) {
  const mark = name => appendFileSync(process.env.DSH_PRIVACY_TEST_EVENTS, name + '\n')
  mark('observing-runtime')
  const spawn = ChildProcess.prototype.spawn
  ChildProcess.prototype.spawn = function (options) {
    const args = options.args ?? []
    const encoded = args.findIndex(arg => /^-encodedcommand$/iu.test(arg))
    if (/(?:pwsh|powershell)(?:\.exe)?$/iu.test(options.file ?? '') && encoded >= 0) {
      const command = Buffer.from(args[encoded + 1] ?? '', 'base64').toString('utf16le')
      if (/Win32_Processor|Windows NT\\CurrentVersion/iu.test(command)) mark('hardware-probe')
    }
    return spawn.call(this, options)
  }
  channel('undici:client:beforeConnect').subscribe(({ connectParams }) => {
    if (connectParams.hostname === 'dsh-otel-collector.deepseeksvc.com') mark('collector-connect')
    if (connectParams.hostname === '127.0.0.1') mark('loopback-connect')
  })
}

