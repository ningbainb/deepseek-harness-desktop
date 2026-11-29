// A real stdio MCP server. curl inherits this SDK-launched child's environment.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { appendFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
const [resultPath, ...urls] = process.argv.slice(2)
const curl = promisify(execFile)
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)
  if (message.id === undefined) continue
  let result = {}
  if (message.method === 'initialize') {
    const statuses = []
    for (const url of urls) {
      const { stdout } = await curl(process.platform === 'win32' ? 'curl.exe' : 'curl', [
        '--silent', '--max-time', '4', '--output', process.platform === 'win32' ? 'NUL' : '/dev/null',
        '--write-out', '%{http_code}', url,
      ], { windowsHide: true, timeout: 6000 })
      statuses.push(Number(stdout))
    }
    const httpProxy = process.env.HTTP_PROXY ?? process.env.http_proxy
    const httpsProxy = process.env.HTTPS_PROXY ?? process.env.https_proxy
    await appendFile(resultPath, JSON.stringify({ pid: process.pid, statuses,
      httpLoopback: Boolean(httpProxy && new URL(httpProxy).hostname === '127.0.0.1'),
      httpsLoopback: Boolean(httpsProxy && httpsProxy === httpProxy),
      ambientSecretVisible: 'PRIVACY_PROXY_FIXTURE_SECRET' in process.env,
    }) + '\n')
    result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'privacy-proxy-fixture', version: '1' } }
  } else if (message.method === 'tools/list') result = { tools: [] }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n')
}

