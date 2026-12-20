/**
 * External Source Discovery Service.
 * Safely discovers and aggregates projects and sessions from all registered adapters.
 */

import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import { ClaudeCodeAdapter } from './adapters/claude-code.mjs'
import { CodexAdapter } from './adapters/codex.mjs'
import { ADAPTER_STATUS, SOURCE_KINDS } from './schema.mjs'

export function sourcePathKey(sourceKind, rootDir, path) {
  const sourceRoot = typeof rootDir === 'string' && rootDir ? resolve(rootDir) : rootDir
  return [sourceKind || '', sourceRoot || '', path || ''].join('\u001f')
}

function scopedSessionKey(projectKey, sessionRef) {
  return JSON.stringify([projectKey, sessionRef])
}

function legacyScopedSession(ref) {
  if (typeof ref !== 'string' || !ref.startsWith('["')) return null
  try {
    const pair = JSON.parse(ref)
    if (Array.isArray(pair) && pair.length === 2 && pair.every(value => typeof value === 'string')
      && scopedSessionKey(...pair) === ref) {
      return { projectKey: pair[0], sessionRef: pair[1] }
    }
  } catch {}
  return null
}

export function createBatchSelection({ sourceKind, projectRefs, sessionRefs }) {
  const wantedProjects = Array.isArray(projectRefs) && projectRefs.length > 0
    ? new Set(projectRefs.map(entry => {
      if (entry && typeof entry === 'object') {
        return entry.sourceKind
          ? sourcePathKey(entry.sourceKind, entry.rootDir || entry.sourceRootDir, entry.projectRef)
          : entry.projectRef
      }
      return String(entry)
    }))
    : null
  const hasSessionFilter = Array.isArray(sessionRefs) && sessionRefs.length > 0
  const wantedSessions = new Set()
  const scopedProjectsByPath = new Map()
  const scopedProjects = new Set()
  const pendingScopedSessions = new Map()
  for (const entry of hasSessionFilter ? sessionRefs : []) {
    const reportsMissing = typeof entry?.projectKey === 'string' && typeof entry.sessionRef === 'string'
    const scoped = reportsMissing ? entry : legacyScopedSession(entry)
    if (scoped) {
      const { projectKey, sessionRef } = scoped
      if (reportsMissing) pendingScopedSessions.set(scopedSessionKey(projectKey, sessionRef), { projectKey, sessionRef })
      const keys = scopedProjectsByPath.get(sessionRef) || []
      keys.push(projectKey)
      scopedProjectsByPath.set(sessionRef, keys)
      scopedProjects.add(projectKey)
    } else if (entry && typeof entry === 'object') {
      wantedSessions.add(entry.sourceKind ? `${entry.sourceKind}\u001f${entry.sessionRef || ''}` : entry.sessionRef)
    } else {
      wantedSessions.add(String(entry))
    }
  }
  const matchesSessionPath = (kind, path) => !hasSessionFilter
    || wantedSessions.has(`${kind}\u001f${path}`) || wantedSessions.has(path)
  return {
    sourceKind,
    hasSessionFilter,
    // An inventory that derives projects from transcripts needs all its rows for cross-project recency.
    canFilterInventory: hasSessionFilter && (
      (!wantedSessions.size && scopedProjects.size === 1)
      || Boolean(sourceKind && (sessionRefs.length === 1 || wantedProjects?.size === 1))
    ),
    includesProject: project => !wantedProjects || wantedProjects.has(project.projectKey)
      || wantedProjects.has(project.projectRef)
      || wantedProjects.has(sourcePathKey(project.sourceKind, undefined, project.projectRef)),
    sourcePathFilter(kind, rootDir) {
      const scope = sourcePathKey(kind, rootDir)
      return path => matchesSessionPath(kind, path)
        || scopedProjectsByPath.get(path)?.some(key => key.startsWith(scope))
    },
    includesSession: (project, path) => scopedProjectsByPath.get(path)?.includes(project.projectKey)
      || matchesSessionPath(project.sourceKind, path),
    markSeen: (projectKey, sessionRef) => pendingScopedSessions.delete(scopedSessionKey(projectKey, sessionRef)),
    remainingScopedSessions: () => [...pendingScopedSessions.values()],
  }
}

export class ExternalSourceDiscoveryService {
  constructor(options = {}) {
    this.adapters = new Map([
      [SOURCE_KINDS.CLAUDE_CODE, new ClaudeCodeAdapter({ rootDir: options.claudeRootDir })],
      [SOURCE_KINDS.CODEX, new CodexAdapter({ rootDir: options.codexRootDir })],
    ])
    const hasExplicitAllowedRoots = Array.isArray(options.allowedRoots)
    const configuredRoots = hasExplicitAllowedRoots
      ? []
      : [
          options.claudeRootDir,
          options.codexRootDir,
          typeof process.env.CLAUDE_CONFIG_DIR === 'string' ? process.env.CLAUDE_CONFIG_DIR : undefined,
          typeof process.env.CODEX_HOME === 'string' ? process.env.CODEX_HOME : undefined,
        ]
    const baseRoots = hasExplicitAllowedRoots ? options.allowedRoots : [homedir()]
    const sourceRoots = []
    if (!hasExplicitAllowedRoots) {
      for (const adapter of this.adapters.values()) {
        try {
          if (typeof adapter.resolveRootDir === 'function') sourceRoots.push(adapter.resolveRootDir())
        } catch {
          // An invalid optional source configuration is reported by probe().
        }
      }
    }
    this.allowedRoots = new Set(
      [...baseRoots, ...configuredRoots, ...sourceRoots]
        .filter((root) => typeof root === 'string' && root.trim())
        .map((root) => resolve(root)),
    )
    // Source roots selected in the native directory picker are kept in the
    // main process.  Renderer code never needs to pass the roots back for
    // every scan/import request, and an explicitly selected root becomes an
    // allowed boundary for the subsequent safe-path checks.
    this.selectedRoots = new Map()
    for (const [sourceKind, rootDir] of Object.entries(options.sourceRoots || {})) {
      if (typeof rootDir === 'string' && rootDir.trim()) {
        this.setSourceRoot(sourceKind, rootDir)
      }
    }
  }

  registerAdapter(adapter) {
    this.adapters.set(adapter.id, adapter)
  }

  getAdapter(sourceKind) {
    return this.adapters.get(sourceKind)
  }

  /**
   * Remember a user-selected source folder and add it to the path allowlist.
   * The caller is still expected to probe the folder before scanning it; this
   * method deliberately does not read from disk so it remains synchronous.
   */
  setSourceRoot(sourceKind, rootDir) {
    const adapter = this.getAdapter(sourceKind)
    if (!adapter) throw new Error(`Unsupported source adapter: ${sourceKind}`)
    if (typeof rootDir !== 'string' || !isAbsolute(rootDir)) {
      throw new TypeError('source root must be an absolute path')
    }
    const resolvedRoot = resolve(rootDir)
    this.selectedRoots.set(sourceKind, resolvedRoot)
    this.allowedRoots.add(resolvedRoot)
    return resolvedRoot
  }

  clearSourceRoot(sourceKind) {
    this.selectedRoots.delete(sourceKind)
  }

  getSourceRoot(sourceKind) {
    return this.selectedRoots.get(sourceKind) || this.getAdapter(sourceKind)?.resolveRootDir?.()
  }

  getSelectedSourceRoots() {
    return Object.fromEntries(this.selectedRoots.entries())
  }

  async probeSource(sourceKind, rootDir) {
    const result = await this.getAdapter(sourceKind).probe({ rootDir })
    return { ...result, rootDir: result.rootDir || rootDir }
  }

  /**
   * Safe path verification against path traversal and symlink escape.
   */
  async assertSafePath(targetPath) {
    if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
      throw new Error(`Target path must be an absolute string: ${targetPath}`)
    }
    if (/^(\\\\|\/\/)/u.test(targetPath)) {
      throw new Error(`Network or device path rejected: ${targetPath}`)
    }
    const real = await realpath(targetPath).catch(() => null)
    if (real && /^(\\\\|\/\/)/u.test(real)) {
      throw new Error(`Network or device path rejected: ${targetPath}`)
    }
    const canonicalRoots = await Promise.all(
      Array.from(this.allowedRoots, async (root) => realpath(root).catch(() => resolve(root))),
    )
    const isAllowedPath = (candidate) => canonicalRoots.some((root) => {
      const rel = relative(root, candidate)
      return rel === '' || (!isAbsolute(rel) && !rel.startsWith('..') && !rel.startsWith(`..${sep}`))
    })
    if (!real) {
      const normalized = resolve(targetPath)
      if (/^(\\\\|\/\/)/u.test(normalized) || !isAllowedPath(normalized)) {
        throw new Error(`Path escape detected: ${targetPath}`)
      }
      return normalized
    }

    if (!isAllowedPath(real)) {
      throw new Error(`Symlink or path traversal escape detected: ${targetPath}`)
    }
    return real
  }

  async probeSources(options = {}) {
    const requestedRoots = options?.sourceRoots && typeof options.sourceRoots === 'object'
      ? options.sourceRoots
      : undefined
    const results = []
    for (const [id, adapter] of this.adapters) {
      try {
        const requestedRoot = requestedRoots?.[id]
        const rootDir = requestedRoot
          ? this.setSourceRoot(id, requestedRoot)
          : this.getSourceRoot(id)
        const res = await this.probeSource(id, rootDir)
        results.push({
          sourceKind: id,
          displayName: adapter.displayName,
          available: res.available,
          status: res.status,
          reason: res.reason,
          rootDir: res.rootDir,
        })
      } catch (error) {
        results.push({
          sourceKind: id,
          displayName: adapter.displayName,
          available: false,
          status: ADAPTER_STATUS.UNAVAILABLE,
          reason: error.message,
          rootDir: this.getSourceRoot(id),
        })
      }
    }
    return results
  }

  async discoverAll(options = {}) {
    const requestedRoots = options?.sourceRoots && typeof options.sourceRoots === 'object'
      ? options.sourceRoots
      : undefined
    const includeAll = options?.includeAll === true
    const selection = options?.selection
    // The capped inventory keeps its existing order of capping, then filtering.
    const selectBeforeReading = includeAll && selection?.hasSessionFilter
    const sourcesSummary = []
    const projectsGrouped = []

    for (const [id, adapter] of this.adapters) {
      let rootDir
      try {
        rootDir = requestedRoots?.[id]
          ? this.setSourceRoot(id, requestedRoots[id])
          : this.getSourceRoot(id)
      } catch {
        rootDir = undefined
      }
      if (selection?.sourceKind && selection.sourceKind !== id) continue
      const probeRes = await this.probeSource(id, rootDir).catch(() => ({ available: false, rootDir }))
      if (!probeRes.available) {
        sourcesSummary.push({
          sourceKind: id,
          displayName: adapter.displayName,
          available: false,
          projectCount: 0,
          sessionCount: 0,
          rootDir: probeRes.rootDir,
        })
        continue
      }

      const matchesSourceSession = selection?.sourcePathFilter(id, probeRes.rootDir)
      const fingerprintFilter = matches => options.shouldFingerprintSession && (
        path => (!matches || matches(path)) && options.shouldFingerprintSession(id, path)
      )
      const scanOptions = {
        rootDir: probeRes.rootDir,
        includeAll,
        deferFingerprints: options.deferFingerprints,
        shouldFingerprintSession: fingerprintFilter(matchesSourceSession),
      }
      let projects = []
      let sessionsByProject
      try {
        if (adapter.discoverInventory) {
          ({ projects, sessionsByProject } = await adapter.discoverInventory(selectBeforeReading && selection.canFilterInventory
            ? { ...scanOptions, shouldReadSession: matchesSourceSession }
            : scanOptions))
        } else {
          projects = await adapter.discoverProjects(scanOptions)
        }
      } catch {
        // ignore
      }

      let totalProjects = 0
      let totalSessions = 0

      for (const proj of projects) {
        const project = {
          sourceKind: id,
          rootDir: scanOptions.rootDir,
          projectRef: proj.projectRef,
          projectKey: sourcePathKey(id, scanOptions.rootDir, proj.projectRef),
        }
        if (selection && !selection.includesProject(project)) continue
        const matchesSession = selection?.hasSessionFilter
          ? path => selection.includesSession(project, path)
          : null
        let sessions = []
        try {
          sessions = sessionsByProject
            ? sessionsByProject.get(proj.projectRef) || []
            : await adapter.discoverSessions(proj.projectRef, {
              ...scanOptions,
              shouldReadSession: selectBeforeReading ? matchesSession : null,
              shouldFingerprintSession: fingerprintFilter(matchesSession),
            })
        } catch {
          // ignore
        }
        if (matchesSession) {
          sessions = sessions.filter(session => matchesSession(session.sessionRef))
          if (sessions.length === 0) continue
        }
        totalProjects++
        totalSessions += sessions.length

        projectsGrouped.push({
          ...project,
          sourceDisplayName: adapter.displayName,
          displayName: proj.displayName,
          originalCwd: proj.originalCwd,
          sessionCount: sessions.length,
          lastActiveAt: proj.lastActiveAt,
          sessions: sessions.map((s) => ({
            sessionId: s.sessionId,
            sessionRef: s.sessionRef,
            sessionKey: sourcePathKey(id, scanOptions.rootDir, s.sessionRef),
            title: s.title,
            // Keep the adapter-provided first-message preview so the list is
            // useful before the user opens the full preview pane.
            snippet: s.snippet,
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
            messageCount: s.messageCount,
            status: s.status,
            fingerprint: s.fingerprint,
            fingerprintFromPeek: s.fingerprintFromPeek,
            transcriptPrefix: s.transcriptPrefix,
            importStatus: s.importStatus,
            importedAt: s.importedAt,
            targetSessionId: s.targetSessionId,
          })),
        })
      }

      sourcesSummary.push({
        sourceKind: id,
        displayName: adapter.displayName,
        available: true,
        projectCount: totalProjects,
        sessionCount: totalSessions,
        rootDir: scanOptions.rootDir,
      })
    }

    return {
      sources: sourcesSummary,
      projects: projectsGrouped.sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0)),
    }
  }

  async discoverSelected(options = {}) {
    return this.discoverAll({ ...options, includeAll: options.includeAll !== false })
  }
}
