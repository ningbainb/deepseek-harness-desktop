import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { keepFileLockReceipt } from '../file-lock-receipt.mjs'

export function withConnectorFileLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  return keepFileLockReceipt(locked => withFileLock(path, locked), operation, {
    isCommitted: () => true,
    onLockCleanupError: () => process.emitWarning('Connector file lock cleanup failed.', { code: 'DSH_CONNECTOR_LOCK_CLEANUP' }),
  })
}
