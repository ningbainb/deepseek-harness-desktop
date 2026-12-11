import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Stage and verify the JSON before replacing the ledger in the same directory. */
export async function publishJsonLedger(
  path: string,
  kind: 'tasks-v2' | 'tasks-v3',
  randomId: () => string,
  document: object,
  verify: (raw: string) => boolean,
  verificationError: string,
): Promise<void> {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true })
  const temporary = join(directory, `.${kind}-${process.pid}-${randomId()}.tmp`)
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(`${JSON.stringify(document, null, 2)}\n`, 'utf8')
    } finally {
      await file.close()
    }
    if (!verify(await readFile(temporary, 'utf8'))) throw new Error(verificationError)
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}
