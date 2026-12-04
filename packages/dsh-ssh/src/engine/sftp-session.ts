import type { Client, SFTPWrapper } from 'ssh2'

type SftpCallback<T> = (error?: Error | null, value?: T) => void
type SftpCall<T> = (sftp: SFTPWrapper, finish: SftpCallback<T>) => void
export type SftpRequest = <T>(start: SftpCall<T>) => Promise<T>

export interface SftpSession {
  request: SftpRequest
  abort: (cause: unknown) => void
}

/** One subsystem channel owns every request until its response or channel failure. */
export async function withSftp<T>(client: Client, run: (session: SftpSession) => Promise<T>): Promise<T> {
  const session = await new Promise<ReturnType<typeof ownSftpChannel>>((resolve, reject) => {
    // Install the listeners in the callback because the server can close the
    // channel in the same network input that completed opening it.
    client.sftp((error, channel) => error == null ? resolve(ownSftpChannel(channel)) : reject(error))
  })
  try {
    return await run(session)
  } finally {
    session.end()
  }
}

function ownSftpChannel(sftp: SFTPWrapper): SftpSession & { end: () => void } {
  const pending = new Set<(error: Error) => void>()
  let failure: Error | undefined
  let ended = false
  const endOnce = (): void => {
    if (ended) return
    ended = true
    try { sftp.end() } catch { /* The channel can already be closed. */ }
  }
  const fail = (error: Error): void => {
    if (failure) return
    failure = error
    for (const cancel of pending) cancel(error)
    endOnce()
  }
  const onEnd = (): void => fail(new Error('SFTP channel ended before the request completed'))
  const onClose = (): void => {
    fail(new Error('SFTP channel closed before the request completed'))
    sftp.off('end', onEnd)
    sftp.off('error', fail)
  }
  sftp.once('end', onEnd)
  sftp.once('close', onClose)
  sftp.on('error', fail)

  function request<T>(start: SftpCall<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      if (failure) {
        reject(failure)
        return
      }
      const finish: SftpCallback<T> = (error, value) => {
        if (!pending.delete(cancel)) return
        if (error == null) resolve(value as T)
        else reject(error)
      }
      const cancel = (error: Error): void => finish(error)
      pending.add(cancel)
      try {
        start(sftp, finish)
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }
  return {
    request,
    end: endOnce,
    abort: cause => fail(cause instanceof Error ? cause : new Error(String(cause))),
  }
}
