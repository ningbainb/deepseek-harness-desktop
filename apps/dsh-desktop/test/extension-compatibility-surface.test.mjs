import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('Extension Dock presents declared Desktop compatibility requirements and runtime evidence', async () => {
  const source = await readFile(new URL('../src/ui/extensions.mjs', import.meta.url), 'utf8')

  assert.match(source, /function compatibilityFacts\(compatibility\)/u)
  assert.match(source, /Desktop API \$\{requirements\.desktopApi\}/u)
  assert.match(source, /需要能力 \$\{requirements\.capabilities\.join\(', '\)\}/u)
  assert.match(source, /需要 Surface \$\{requirements\.surfaces\.join\(', '\)\}/u)
  assert.match(source, /已测 DSH \$\{tested\.runtime\}/u)
  assert.match(source, /'desktop-api-range'/u)
  assert.match(source, /'capability-missing'/u)
  assert.match(source, /'surface-unsupported'/u)
  assert.match(source, /'known-native-image-drop-conflict'/u)
  assert.match(source, /会抢占原生图片拖放事件/u)
  assert.match(source, /保留安装状态，请移除或改用后续经验证版本/u)
})

test('Extension Dock separates unified management from Creative Workshop discovery', async () => {
  const html = await readFile(new URL('../src/ui/extensions.html', import.meta.url), 'utf8')
  const group = /<nav class="page-tabs" data-tab-group="plugins"[\s\S]*?<\/nav>/u.exec(html)?.[0] ?? ''
  assert.match(group, />已安装 /u)
  assert.match(group, />创意工坊 /u)
  assert.match(group, /id="plugin-settings-tab"[^>]*>插件维护</u)
  assert.doesNotMatch(group, />内置能力 /u)
  assert.match(html, /data-open-dock-tab="plugins-tab"><span class="dock-destination-copy"><strong>已安装<\/strong><span>启停、更新和配置插件/u)
  assert.match(html, /data-open-legacy-dock-tab="plugins-tab"><span class="dock-destination-copy"><strong>本地安装与恢复/u)
  assert.match(html, /data-native-destination="experimental-plugins" data-open-dock-tab="plugins-tab"><span class="dock-destination-copy"><strong>官方实验性插件/u)
  assert.match(group, /id="market-tab"[^>]*data-native-page="workshop"/u)
  assert.match(html, /用户技能默认写入 <code>~\/.dsh\/skills<\/code>/u)
  assert.match(html, /兼容扫描 <code>~\/.agents\/skills<\/code>/u)
  assert.match(html, /data-open-dock-tab="models-page-tab"><span class="dock-destination-copy"><strong>模型<\/strong><span>连接供应商、聚合中转与默认模型<\/span>/u)
})

test('Extension Dock retains Agent Team configuration under more tools and uses the rc3 runtime', async () => {
  const [html, script, collaboration] = await Promise.all([
    readFile(new URL('../src/ui/extensions.html', import.meta.url), 'utf8'),
    readFile(new URL('../src/ui/extensions.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../../../packages/dsh-web-ui-settings/src/client/AgentTeamSettingsCard.tsx', import.meta.url), 'utf8'),
  ])
  assert.doesNotMatch(html, /id="agent-team-enabled"/u)
  assert.match(script, /packageName: '@deepseek-ai\/dsh-agent-team'/u)
  assert.match(html, /id="agent-team-tab"[^>]+data-setting="agent-team"[^>]+data-group="more-tools"/u)
  assert.match(collaboration, /role="switch"/u)
  assert.match(collaboration, /setAgentTeamEnabled\(target\)/u)
  assert.match(collaboration, /共享任务板/u)
  assert.match(collaboration, /会话、草稿和项目文件不会被删除/u)
})

test('Extension Dock renders built-in capabilities before the async inventory refresh', async () => {
  const script = await readFile(new URL('../src/ui/extensions.mjs', import.meta.url), 'utf8')
  const initialRender = script.lastIndexOf('renderNativePlugins()')
  const initialRefresh = script.lastIndexOf('await refresh()')

  assert.ok(initialRender >= 0, 'built-in capabilities have an eager initial render')
  assert.ok(initialRender < initialRefresh, 'the eager render does not depend on Runtime inventory availability')
})

test('Extension Dock keeps healthy plugin state quiet and technical fields inside advanced information', async () => {
  const script = await readFile(new URL('../src/ui/extensions.mjs', import.meta.url), 'utf8')
  assert.match(script, /if \(presentation\.label === ''\) return ''/u)
  assert.doesNotMatch(script, /badge compatible[^\n]*compatibilityLabels/u)
  assert.match(script, /plugin-advanced-information/u)
  for (const field of ['Compatibility', 'Runtime Range', 'Source', 'Package Name', 'Integrity']) {
    assert.match(script, new RegExp(field, 'u'))
  }
})

test('Extension Dock gives a failed plugin scoped recovery and safe diagnostic actions', async () => {
  const script = await readFile(new URL('../src/ui/extensions.mjs', import.meta.url), 'utf8')
  assert.match(script, /data-restart-plugin/u)
  assert.match(script, /data-disable-plugin/u)
  assert.match(script, /data-copy-plugin-diagnostics/u)
  assert.match(script, /await window\.dshDesktop\.restartRuntime\(\)/u)
  assert.match(script, /setPluginEnabled\(disablePluginButton\.dataset\.disablePlugin, false\)/u)
  assert.match(script, /诊断信息已复制/u)
})

test('Extension Dock plugin dialogs and icon-only controls have accessible contracts', async () => {
  const [html, script] = await Promise.all([
    readFile(new URL('../src/ui/extensions.html', import.meta.url), 'utf8'),
    readFile(new URL('../src/ui/extensions.mjs', import.meta.url), 'utf8'),
  ])
  assert.match(html, /<dialog id="plugin-dialog"[^>]*aria-labelledby="plugin-dialog-title"[^>]*aria-describedby="plugin-dialog-description"/u)
  assert.match(html, /role="status" aria-live="polite"/u)
  assert.match(script, /event\.key === 'Escape'/u)
  assert.match(script, /event\.key !== 'Tab'/u)
  assert.match(script, /aria-label="查看 /u)
  assert.match(script, /aria-label="返回已安装插件"/u)
})

test('Extension Dock does not expose the retired permission reconfirmation control', async () => {
  const [html, script] = await Promise.all([
    readFile(new URL('../src/ui/extensions.html', import.meta.url), 'utf8'),
    readFile(new URL('../src/ui/extensions.mjs', import.meta.url), 'utf8'),
  ])
  for (const source of [html, script]) {
    assert.doesNotMatch(source, /revoke-full-user-trust/u)
    assert.doesNotMatch(source, /下次启动.*重新确认/u)
  }
})

test('Extension Dock exposes scoped network diagnostics without claiming API or installer probes', async () => {
  const [html, script] = await Promise.all([
    readFile(new URL('../src/ui/extensions.html', import.meta.url), 'utf8'),
    readFile(new URL('../src/ui/extensions.mjs', import.meta.url), 'utf8'),
  ])
  assert.match(html, /id="run-network-diagnostics"/u)
  assert.match(html, /模型 API 与安装子进程会明确标为未探测/u)
  assert.match(script, /official-provider-endpoint-not-exposed/u)
  assert.match(script, /pnpm-proxy-transport-unverified/u)
  assert.match(script, /runNetworkDiagnostics\(\)/u)
})

test('Extension Dock keeps migration spacing in CSP-compatible stylesheet rules', async () => {
  const [html, css] = await Promise.all([
    readFile(new URL('../src/ui/extensions.html', import.meta.url), 'utf8'),
    readFile(new URL('../src/ui/extensions.css', import.meta.url), 'utf8'),
  ])
  assert.doesNotMatch(html, /style=/u)
  assert.match(html, /class="panel-head migration-panel-head"/u)
  assert.match(css, /\.migration-panel-head\s*\{\s*margin-top: 32px;\s*\}/u)
})

test('Extension Dock keeps read-only startup work outside the mutation-wide busy queue', async () => {
  const [html, script] = await Promise.all([
    readFile(new URL('../src/ui/extensions.html', import.meta.url), 'utf8'),
    readFile(new URL('../src/ui/extensions.mjs', import.meta.url), 'utf8'),
  ])
  assert.match(html, /id="dock-settings-state"[^>]*hidden/u)
  assert.match(html, /id="dock-settings-retry"[^>]*hidden/u)
  assert.match(script, /let marketRefreshPromise/u)
  assert.match(script, /let pluginUpdatePromise/u)
  assert.match(script, /listCommunityMarket\(force\)/u)
  assert.match(script, /refreshMarket\(\{ force: true \}\)/u)
  assert.match(script, /await refresh\(\)[\s\S]*void refreshMarket\(\)[\s\S]*void checkPluginUpdates/u)
  assert.doesNotMatch(script, /await extensionOperations\.run\(refresh\)/u)
  assert.doesNotMatch(script, /extensionOperations\.run\(\(\) => checkPluginUpdates/u)
})
