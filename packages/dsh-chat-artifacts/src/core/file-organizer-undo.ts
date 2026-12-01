export const FILE_ORGANIZER_API = '/api/dsh-file-organizer'
export const FILE_ORGANIZER_HEADER = 'x-dsh-file-organizer'
export const FILE_ORGANIZER_APPROVAL = 'file-organizer-undo-approval'
export const FILE_ORGANIZER_APPLY_TOOL = 'fs_apply_organize'

export function isMoveJournalId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(value)
}

export interface FileOrganizationResult {
  id: string
  moved: number
  recoveryRequired?: true
}

export function readFileOrganizationResult(value: unknown): FileOrganizationResult | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { id, moved, recoveryRequired } = value as Partial<FileOrganizationResult>
  if (isMoveJournalId(id) && typeof moved === 'number' && Number.isInteger(moved) && moved >= 1 && moved <= 24) {
    return recoveryRequired === true ? { id, moved, recoveryRequired } : { id, moved }
  }
}
