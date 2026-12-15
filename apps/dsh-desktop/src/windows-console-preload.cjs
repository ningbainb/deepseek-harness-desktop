// A GUI-subsystem Electron executable does not automatically inherit the
// console of the hidden parent process that launches the DSH Node-mode
// runtime. Attach explicitly so restricted-token command children can share
// that hidden console instead of allocating a visible one.
if (process.platform === 'win32') {
  require('./windows-runner-console.cjs').installRunnerConsolePropagation()
  try {
    const koffi = require('koffi')
    const kernel32 = koffi.load('kernel32.dll')
    const attachConsole = kernel32.func('__stdcall', 'AttachConsole', 'int', ['uint32'])
    attachConsole(0xFFFF_FFFF)
  } catch {
    // Best effort: runtime startup and its existing per-spawn hiding remain
    // functional if the optional console attachment is unavailable.
  }

  // The console preload may run from the virtual ASAR or in child workers.
  // Share the material launcher's module instance only in its main thread.
  if (process.argv[1] && !process.argv.includes('--dump-config') && require('node:worker_threads').isMainThread) {
    const { basename, dirname, join, resolve } = require('node:path')
    const root = dirname(__dirname).replace(/([\\/])app\.asar$/i, '$1app.asar.unpacked')
    if (basename(root) === 'app.asar.unpacked' && resolve(process.argv[1]) === join(root, 'src', 'runtime-launcher.mjs')) {
      try {
        require(join(root, 'src', 'runtime-startup-sources.mjs')).primeStartupSources(root)
      } catch { /* Older loaders can still install the archive at boot. */ }
    }
  }
}
