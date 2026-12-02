const chinese = navigator.language.toLowerCase().startsWith('zh')
const translate = (en, zh) => chinese ? zh : en
const labels = {
  title: '加密备份与恢复',
  scope: '将记忆、当前会话的已验证剧本和私人小应用备份到自己的存储。',
  operation: '操作',
  backup: '创建备份',
  restore: '恢复备份',
  provider: '存储',
  address: '.dshsync 文件的 HTTPS 地址',
  username: '用户名',
  password: '应用密码',
  region: '签名区域',
  accessKey: '访问密钥 ID',
  secretKey: '私有访问密钥',
  sessionToken: '会话令牌（选填）',
  phrase: '备份口令（至少 12 个字符）',
  hint: '请保留口令以便恢复。每次尝试后，应用会清除口令与存储凭据。',
  review: '查看并确认',
}

if (chinese) {
  document.documentElement.lang = 'zh'
  document.title = labels.title
  for (const item of document.querySelectorAll('[data-label]')) item.textContent = labels[item.dataset.label]
}

const form = document.querySelector('form')
const output = document.querySelector('#result')
const submit = form.querySelector('button')
const fields = form.elements

fields.kind.addEventListener('change', () => {
  for (const kind of ['webdav', 's3']) {
    const group = document.getElementById(kind)
    group.hidden = group.disabled = fields.kind.value !== kind
    if (group.hidden) for (const field of group.querySelectorAll('input')) field.value = ''
  }
})

const errors = {
  'owner-unavailable': '当前所有者会话已不可用，请重新打开备份窗口。',
  'invalid-destination': '请输入 .dshsync 文件的完整 HTTPS 地址。',
  'invalid-credentials': '请检查存储凭据。',
  'invalid-passphrase': '请输入至少 12 个字符的备份口令。',
  'invalid-envelope': '此文件不是受支持的加密备份。',
  'invalid-snapshot': '无法读取备份数据。',
  'authentication-failed': '备份口令错误，或文件已被修改。',
  'secret-detected': '备份数据可能包含凭据，请移除相关数据后重试。',
  'oversized-backup': '备份超过大小上限。',
  'remote-conflict': '此地址已有备份。请使用新文件名。',
  'webdav-conflict': 'WebDAV 报告冲突。请确认父目录存在，核对文件地址后重试。',
  's3-conflict': 'S3 报告冲突。请检查备份对象是否被同时修改，核对后重试。',
  'remote-rejected': '存储服务拒绝了请求，请检查地址及凭据。',
  'remote-unreachable': '无法通过安全连接访问存储服务。',
  'remote-failed': '存储服务未完成请求。',
  'invalid-store-data': '无法安全读取或校验本地数据。',
  'restore-incomplete': '部分记录未恢复，可以安全重试，已有记录将保留。',
  busy: '另一项备份或恢复正在进行。',
}

function statusMessage(result) {
  if (result?.status === 'cancelled') return translate('Action cancelled.', '已取消。')
  if (result?.status === 'backed-up') return translate('Encrypted backup saved.', '加密备份已保存。')
  const summarize = (domains) => {
    const values = Object.values(domains ?? {})
    const added = values.reduce((sum, row) => sum + row.added, 0)
    const skipped = values.reduce((sum, row) => sum + row.skipped, 0)
    return translate('Added ' + added + (added === 1 ? ' record.' : ' records.') + ' Skipped ' + skipped + '.',
      '已添加 ' + added + ' 条记录，已跳过 ' + skipped + ' 条。')
  }
  if (result?.status === 'restored') return summarize(result.domains)
  if (result?.status === 'error') {
    const domain = { memory: '记忆', plays: '已验证剧本', apps: '私人小应用' }[result.details?.failedDomain]
    const localized = result.code === 'restore-incomplete' && domain
      ? domain + '未能全部恢复。请检查本地数据后重试，已恢复的记录会保留。' : errors[result.code]
    const message = translate(result.message, localized ?? '备份或恢复暂不可用。')
    return Object.keys(result.details?.domains ?? {}).length ? message + ' ' + summarize(result.details.domains) : message
  }
  return translate('Encrypted backup is unavailable.', '加密备份暂不可用。')
}

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (submit.disabled) return
  const kind = fields.kind.value
  const destination = { kind, url: fields.url.value.trim() }
  let credentials
  if (kind === 'webdav') {
    credentials = { username: fields.username.value, password: fields.password.value }
  } else {
    destination.region = fields.region.value.trim()
    credentials = { accessKeyId: fields.accessKeyId.value, secretAccessKey: fields.secretAccessKey.value }
    if (fields.sessionToken.value) credentials.sessionToken = fields.sessionToken.value
  }
  const request = { operation: fields.operation.value, destination, credentials, passphrase: fields.passphrase.value }
  for (const field of form.querySelectorAll('input[type=password]')) field.value = ''
  fields.username.value = ''
  for (const field of fields) field.disabled = true
  output.textContent = translate('Preparing action…', '正在准备…')
  try {
    const pending = window.encryptedSync.submit(request)
    request.credentials = undefined
    request.passphrase = undefined
    output.textContent = statusMessage(await pending)
  } catch {
    output.textContent = statusMessage()
  } finally {
    for (const field of fields) field.disabled = false
    fields.kind.dispatchEvent(new Event('change'))
  }
})
