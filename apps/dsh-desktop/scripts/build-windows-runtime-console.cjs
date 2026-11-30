const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { join } = require('node:path')

// Compile on the native Windows packaging runner with the inbox .NET compiler.
// The redistributable contains only the small console executable.
module.exports = function buildWindowsRuntimeConsole(resources) {
  const framework = join(process.env.SystemRoot, 'Microsoft.NET')
  const compiler = ['Framework64', 'Framework']
    .map(directory => join(framework, directory, 'v4.0.30319', 'csc.exe'))
    .find(candidate => existsSync(candidate))
  if (!compiler) throw new Error('Missing Windows .NET Framework C# compiler')
  const output = join(resources, 'dsh-runtime-console.exe')
  execFileSync(compiler, ['/nologo', '/noconfig', '/reference:System.dll', '/optimize+', '/target:exe', '/platform:anycpu',
    `/out:${output}`, join(__dirname, '..', 'build', 'windows-runtime-console.cs')], { windowsHide: true })
  return output
}
