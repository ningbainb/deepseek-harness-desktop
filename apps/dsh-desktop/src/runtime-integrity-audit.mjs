import { validateProtectedRuntimeGraph } from './runtime-graph-validator.mjs'

const AUTOMATIC_REPAIR_CODES = new Set([
  'PROTECTED_PACKAGE_MISSING',
  'PROTECTED_PACKAGE_VERSION_CONFLICT',
  'PROTECTED_PACKAGE_SOURCE_CONFLICT',
])

const repairReasons = new Map([
  ['EBUSY', '插件环境文件正在使用中，请关闭占用文件的程序后重试。'],
  ['EPERM', '系统拒绝修改插件环境，请检查数据目录的访问权限与文件占用。'],
  ['EACCES', '插件环境目录缺少访问权限。'],
  ['ENOSPC', '插件环境所在磁盘空间不足。'],
  ['ENOENT', '插件环境缺少所需文件。'],
  ['desktop-profile-bootstrap-invalid', '桌面插件配置或依赖目录异常。'],
  ['INVALID_PROFILE_MANIFEST', '桌面插件清单无效。'],
  ['COMMUNITY_PACKAGE_MISSING', '已安装的社区插件缺少文件。'],
  ['COMMUNITY_PACKAGE_INVALID', '已安装的社区插件清单无效。'],
  ['PROTECTED_PACKAGE_MISSING', '桌面运行时缺少受保护的依赖。'],
  ['PROTECTED_PACKAGE_UNREADABLE', '桌面运行时依赖文件无法读取。'],
  ['PROTECTED_PACKAGE_IDENTITY_INVALID', '桌面运行时依赖清单无效。'],
  ['PROTECTED_PACKAGE_SOURCE_CONFLICT', '桌面运行时依赖的来源与当前安装不一致。'],
  ['PROTECTED_PACKAGE_VERSION_CONFLICT', '桌面运行时依赖的版本与当前安装不一致。'],
  ['PROTECTED_TRANSITIVE_VERSION_CONFLICT', '插件依赖的运行时版本与当前桌面版冲突。'],
  ['PROTECTED_PHYSICAL_VERSION_CONFLICT', '插件目录中存在不同版本的运行时依赖。'],
  ['PROTECTED_SINGLETON_SOURCE_CONFLICT', '插件目录中存在另一份需要共享的运行时依赖。'],
])

// Electron invoke sends only the message across IPC. Expose known codes, never filesystem paths or raw subprocess errors.
export function pluginEnvironmentFailureMessage(error) {
  const rollbackErrors = error?.cause instanceof AggregateError ? error.cause.errors : []
  const failure = [error, ...rollbackErrors].find(item => item?.code === 'PLUGIN_ENVIRONMENT_REPAIR_REQUIRED')
  if (!failure) return undefined
  const reasons = failure.cause
    ? [failure.cause.cause?.code, failure.cause.code]
    : [failure.audit?.reasonCode]
  const reason = reasons.find(code => repairReasons.has(code))
  const explanation = reason ? repairReasons.get(reason) + '（' + reason + '）' : '桌面插件环境未能通过检查。'
  const next = rollbackErrors.length > 0
    ? '此前的运行环境未能完整恢复，请先打开诊断与恢复。'
    : '可打开诊断与恢复查看或修复环境，再重试安装。'
  return '[PLUGIN_ENVIRONMENT_REPAIR_REQUIRED] ' + explanation + next
}

function publicAudit(status, reasonCode, fingerprint) {
  return Object.freeze({
    status,
    ...(reasonCode === undefined ? {} : { reasonCode }),
    ...(fingerprint === undefined ? {} : { fingerprint }),
  })
}

/**
 * Read only the profile manifest, protected links, lock graph, and matching
 * pnpm virtual-store entries. Paths and raw error text never leave this API.
 */
export async function auditRuntimeIntegrity({
  profileDir,
  baseline,
  policy,
  managedPackageNames,
  validate = validateProtectedRuntimeGraph,
} = {}) {
  try {
    const result = await validate({ profileDir, baseline, policy, managedPackageNames })
    return publicAudit('healthy', undefined, result.fingerprint)
  } catch (error) {
    if (error?.code === 'ENOENT') return publicAudit('uninitialized', 'PROFILE_NOT_INITIALIZED')
    const reasonCode = typeof error?.code === 'string' && error.code.length > 0
      ? error.code
      : 'RUNTIME_INTEGRITY_UNAVAILABLE'
    return publicAudit(
      AUTOMATIC_REPAIR_CODES.has(reasonCode) ? 'repairable' : 'blocked',
      reasonCode,
    )
  }
}

function repairRequiredError(audit, cause) {
  const error = new Error('plugin environment requires repair', cause === undefined ? undefined : { cause })
  error.code = 'PLUGIN_ENVIRONMENT_REPAIR_REQUIRED'
  error.userMessage = '检测到旧版本留下的插件依赖异常。修复只会重建插件运行环境，不会删除聊天、设置或个人数据。'
  error.audit = audit
  return error
}

/**
 * Run the existing managed-link reconciliation, then prove the resulting
 * dependency graph against the immutable application baseline.
 */
export async function migrateLegacyRuntimeIntegrity({ audit, repair, verify = audit } = {}) {
  if (typeof audit !== 'function' || typeof repair !== 'function' || typeof verify !== 'function') {
    throw new TypeError('runtime integrity migration requires audit and repair callbacks')
  }
  const before = await audit()
  let repairResult
  try {
    repairResult = await repair()
  } catch (error) {
    throw repairRequiredError(before, error)
  }
  const after = await verify()
  if (after.status !== 'healthy') throw repairRequiredError(after)
  return Object.freeze({
    before,
    after,
    repairResult,
    repaired: before.status === 'repairable',
    initialized: before.status === 'uninitialized',
  })
}
