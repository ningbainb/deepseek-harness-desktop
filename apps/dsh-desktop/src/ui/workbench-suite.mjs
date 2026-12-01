const locales = {
  zh: {
    label: '套件组件', loading: '正在读取组件目录…', retry: '重新读取', failed: '未能读取组件目录，请重试。',
    defaults: '“已安装”里可以查看和切换工作台功能。新装默认开启实时统计，桌宠可在设置中开关。浏览器和电脑操控需要你选择驱动并授权。升级沿用你的设置。',
    why: '部分功能为什么默认关闭？', author: '套件作者', feature: '工作台功能', desktop: '桌面支持', compatibility: '兼容入口', configure: '打开设置', open: '打开工具',
  },
  en: {
    label: 'Suite modules', loading: 'Loading modules…', retry: 'Retry', failed: 'Could not load suite modules.',
    defaults: 'Open Installed to see which workbench features are enabled and change them. Live statistics are on by default on new installations. You can turn the pet on or off in settings. Browser and computer control require a driver and permission. Upgrades retain your settings.',
    why: 'Why are some features off by default?', author: 'Suite author', feature: 'Workbench features', desktop: 'Desktop support', compatibility: 'Compatibility', configure: 'Open settings', open: 'Open tool',
  },
}

export function workbenchText(value, language) {
  const lang = language?.startsWith('zh') ? 'zh' : 'en'
  return typeof value === 'string' ? value : value?.[language] ?? value?.[lang] ?? value?.[lang === 'zh' ? 'zh-CN' : 'en-US'] ?? value?.en
}

/** The manifest is loaded on the first expansion. Opening the directory never activates a module. */
export function bindWorkbenchSuite(panel, { language, load, nativeEntry = () => undefined, configure }) {
  const doc = panel.ownerDocument
  const lang = language?.startsWith('zh') ? 'zh' : 'en'
  const copy = locales[lang]
  const body = panel.querySelector('.workbench-suite-body')
  let state = 'idle'
  function element(tag, text) {
    const node = doc.createElement(tag)
    if (text) node.textContent = text
    return node
  }
  async function open() {
    if (!panel.open || state !== 'idle') return
    state = 'loading'
    body.replaceChildren(element('p', copy.loading))
    try {
      const { members, integrationAuthor } = await load()
      if (!Array.isArray(members) || !members.length) throw new TypeError('Empty suite catalog')
      const select = element('select')
      const label = element('label', copy.label)
      label.append(select)
      const output = element('output')
      const groups = new Map()
      for (const member of members) {
        const role = member.role
        if (!groups.has(role)) {
          const group = element('optgroup')
          group.label = copy[role] ?? copy.feature
          groups.set(role, group)
          select.append(group)
        }
        const title = workbenchText(member.displayName, language) || member.name
        const option = element('option', title)
        option.value = member.name
        groups.get(role).append(option)
      }
      function show() {
        const member = members.find(row => row.name === select.value)
        if (!member) return
        const entry = nativeEntry(member)
        const description = workbenchText(member.description, language)
        const identity = [member.name, member.license, member.originalAuthor].filter(Boolean).join(' · ')
        output.replaceChildren()
        if (description) output.append(element('p', description))
        output.append(element('small', identity))
        if (entry?.settings && configure) {
          const button = element('button', entry.settings.tool ? copy.open : copy.configure)
          button.type = 'button'
          button.className = 'secondary'
          button.addEventListener('click', () => configure(entry.settings))
          output.append(button)
        }
      }
      const help = element('details')
      help.append(element('summary', copy.why), element('p', copy.defaults))
      body.replaceChildren(label, output, help)
      if (integrationAuthor) panel.querySelector(':scope > summary').append(element('small', `${copy.author} · ${integrationAuthor}`))
      select.addEventListener('change', show)
      show()
      state = 'ready'
    } catch {
      const retry = element('button', copy.retry)
      retry.type = 'button'
      retry.addEventListener('click', () => { state = 'idle'; void open() }, { once: true })
      body.replaceChildren(element('p', copy.failed), retry)
      state = 'failed'
    }
  }
  panel.addEventListener('toggle', open)
}
