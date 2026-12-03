/**
 * Conversation Import Service.
 * Central coordinator managing discovery, preview plans, context reconstruction,
 * project matching, session creation transaction, and ledger commits.
 */

import { randomUUID } from 'node:crypto'

import { ContextReconstructor } from './context-reconstructor.mjs'
import { ExternalSourceDiscoveryService, sourceProjectKey } from './discovery.mjs'
import { ImportLedgerStore } from './ledger.mjs'
import { ProjectMatcher } from './project-matcher.mjs'
import { Redactor } from './redaction.mjs'
import { IMPORT_LIMITS, IMPORT_STATE, LEDGER_STATUS } from './schema.mjs'
import { DSHSessionBridge } from './session-bridge.mjs'

class ChangedImportSourceError extends Error {}

export class ConversationImportService {
  constructor(options = {}) {
    this.discovery = new ExternalSourceDiscoveryService(options)
    this.ledger = new ImportLedgerStore(options)
    this.bridge = new DSHSessionBridge(options)
    this.currentWorkspaceDir = options.currentWorkspaceDir || process.cwd()
    this.activePlans = new Map()
    this.importsInFlight = new Map()
    this.activeBatchPlans = new Map()
    this.activeBatches = new Map()
    this.batchProgressListeners = new Set()
    this.activeSearchController = null
  }

  setCurrentWorkspaceDir(dir) {
    this.currentWorkspaceDir = dir
  }

  setSourceRoot(sourceKind, rootDir) {
    return this.discovery.setSourceRoot(sourceKind, rootDir)
  }

  clearSourceRoot(sourceKind) {
    return this.discovery.clearSourceRoot(sourceKind)
  }

  getSourceRoots() {
    return this.discovery.getSelectedSourceRoots()
  }

  subscribeBatchProgress(listener) {
    if (typeof listener !== 'function') throw new TypeError('batch progress listener must be a function')
    this.batchProgressListeners.add(listener)
    return () => this.batchProgressListeners.delete(listener)
  }

  _emitBatchProgress(payload) {
    for (const listener of [...this.batchProgressListeners]) {
      try { listener(payload) } catch { /* progress observers are best effort */ }
    }
  }

  async probeSources(options = {}) {
    return this.discovery.probeSources(options)
  }

  async discoverAll(options = {}) {
    return this._annotateSessions(await this.discovery.discoverAll({ ...options, deferFingerprints: true }))
  }

  /**
   * Discover the selected Claude/Codex folders without the normal UI caps.
   * This is intentionally separate from discoverAll() so the regular picker
   * remains quick while the explicit "导入全部" action can process history
   * accumulated over many years.
   */
  async discoverSelected(options = {}) {
    return this._annotateSessions(await this.discovery.discoverSelected({ ...options, deferFingerprints: true }))
  }

  async _annotateSessions(discoveryResult, ledgerSnapshot) {
    // Listing new sessions should not read every transcript in full.
    ledgerSnapshot ??= await this.ledger.readSnapshot()
    for (const proj of discoveryResult.projects) {
      for (const sess of proj.sessions) {
        const sourceSessionId = sess.sessionId || sessionIdFromRef(sess.sessionRef)
        if (!ledgerSnapshot.hasSource(proj.sourceKind, sourceSessionId)) {
          sess.importStatus = 'not-imported'
          continue
        }
        sess.fingerprint = await this.discovery.getAdapter(proj.sourceKind).fingerprint(sess.sessionRef).catch(() => '')
        const statusInfo = ledgerSnapshot.checkSessionStatus(proj.sourceKind, sourceSessionId, sess.fingerprint)
        sess.importStatus = sess.fingerprint ? statusInfo.status : LEDGER_STATUS.SOURCE_UPDATED
        sess.importedAt = statusInfo.importedAt
        sess.targetSessionId = statusInfo.targetSessionId
      }
    }
    return discoveryResult
  }

  /**
   * Build one plan for one or more external projects. The plan contains only
   * bounded session metadata; transcript bodies are read just before each
   * import so a large source folder does not duplicate all history in memory.
   */
  async createBatchPreviewPlan({ sourceKind, projectRefs, sessionRefs, manualMappings = {}, includeAll = true, sourceRoots } = {}) {
    const discoveryResult = await this.discovery.discoverSelected({
      includeAll: includeAll !== false,
      sourceRoots,
      deferFingerprints: true,
    })
    const ledgerSnapshot = await this.ledger.readSnapshot()
    await this._annotateSessions(discoveryResult, ledgerSnapshot)
    const wantedProjects = Array.isArray(projectRefs) && projectRefs.length > 0
      ? new Set(projectRefs.map(entry => {
        if (entry && typeof entry === 'object') {
          return entry.sourceKind
            ? sourceProjectKey(entry.sourceKind, entry.rootDir || entry.sourceRootDir, entry.projectRef)
            : entry.projectRef
        }
        return String(entry)
      }))
      : null
    const selectedProjects = discoveryResult.projects.filter((project) => {
      if (sourceKind && project.sourceKind !== sourceKind) return false
      if (!wantedProjects) return true
      return wantedProjects.has(project.projectKey) || wantedProjects.has(project.projectRef)
        || wantedProjects.has(sourceProjectKey(project.sourceKind, undefined, project.projectRef))
    })
    const pendingScopedSessions = new Map()
    const wantedSessions = Array.isArray(sessionRefs) && sessionRefs.length > 0
      ? new Set(sessionRefs.map(entry => {
        if (typeof entry?.projectKey === 'string' && typeof entry.sessionRef === 'string') {
          const key = JSON.stringify([entry.projectKey, entry.sessionRef])
          pendingScopedSessions.set(key, { projectKey: entry.projectKey, sessionRef: entry.sessionRef })
          return key
        }
        if (entry && typeof entry === 'object') {
          return entry.sourceKind ? `${entry.sourceKind}\u001f${entry.sessionRef || ''}` : entry.sessionRef
        }
        return String(entry)
      }))
      : null

    const projectPlans = []
    const items = []
    const workspaceGroups = new Map()
    for (const project of selectedProjects) {
      const { projectKey } = project
      const sessions = project.sessions || []
      const selectedSessions = wantedSessions
        ? sessions.filter(({ sessionRef }) => wantedSessions.has(JSON.stringify([projectKey, sessionRef]))
          || wantedSessions.has(`${project.sourceKind}\u001f${sessionRef}`) || wantedSessions.has(sessionRef))
        : sessions
      if (wantedSessions && selectedSessions.length === 0) continue
      const manualProjectCwd = resolveManualMapping(manualMappings, projectKey, project.projectRef)
      const matchResult = await ProjectMatcher.matchProject(
        {
          originalCwd: project.originalCwd,
          manualCwd: manualProjectCwd,
        },
        this.currentWorkspaceDir,
      )
      const effectiveCwd = matchResult.canImport
        ? matchResult.matchedPath || project.originalCwd
        : undefined
      const sessionItems = []
      for (const session of selectedSessions) {
        pendingScopedSessions.delete(JSON.stringify([projectKey, session.sessionRef]))
        const sourceSessionId = session.sessionId || sessionIdFromRef(session.sessionRef)
        if (!session.fingerprint) {
          session.fingerprint = await this.discovery.getAdapter(project.sourceKind).fingerprint(session.sessionRef).catch(() => '')
        }
        const existingRec = ledgerSnapshot.findReusableImport(
          project.sourceKind,
          sourceSessionId,
          session.fingerprint || '',
        )
        const item = {
          itemId: `item-${randomUUID()}`,
          projectKey,
          sourceKind: project.sourceKind,
          sourceDisplayName: project.sourceDisplayName,
          sourceRootDir: project.rootDir,
          projectRef: project.projectRef,
          projectName: project.displayName,
          originalCwd: project.originalCwd,
          sessionRef: session.sessionRef,
          sourceSessionId,
          fingerprint: session.fingerprint || '',
          title: session.title || 'Untitled Session',
          snippet: session.snippet || '',
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          messageCount: session.messageCount || 0,
          status: session.status,
          importStatus: existingRec ? 'imported' : session.importStatus,
          existingRec,
          effectiveCwd,
          matchResult,
        }
        items.push(item)
        sessionItems.push(item)
      }

      const workspaceKey = effectiveCwd
        ? normalizePathKey(effectiveCwd)
        : `unmapped:${projectKey}`
      const group = workspaceGroups.get(workspaceKey) || {
        workspaceKey,
        targetPath: effectiveCwd,
        projectKeys: [],
        projectNames: [],
        sessionCount: 0,
        alreadyImportedCount: 0,
        requiresManualSelection: false,
      }
      group.projectKeys.push(projectKey)
      group.projectNames.push(project.displayName)
      group.sessionCount += sessionItems.length
      group.alreadyImportedCount += sessionItems.filter((item) => Boolean(item.existingRec)).length
      group.requiresManualSelection ||= matchResult.requiresManualSelection || !matchResult.canImport
      workspaceGroups.set(workspaceKey, group)

      projectPlans.push({
        projectKey,
        sourceKind: project.sourceKind,
        sourceDisplayName: project.sourceDisplayName,
        sourceRootDir: project.rootDir,
        projectRef: project.projectRef,
        displayName: project.displayName,
        originalCwd: project.originalCwd,
        effectiveCwd,
        sessionCount: sessionItems.length,
        alreadyImportedCount: sessionItems.filter((item) => Boolean(item.existingRec)).length,
        requiresManualSelection: matchResult.requiresManualSelection || !matchResult.canImport,
        matchResult: publicMatchResult(matchResult),
      })
    }

    const unavailableSessions = [...pendingScopedSessions.values()]
    const unavailableMappings = Object.fromEntries(unavailableSessions.flatMap(({ projectKey }) => {
      const target = resolveManualMapping(manualMappings, projectKey)
      return target ? [[projectKey, target]] : []
    }))
    const planId = `batch-plan-${randomUUID()}`
    const plan = {
      planId,
      createdAt: Date.now(),
      expiresAt: Date.now() + IMPORT_LIMITS.PLAN_TTL_MS,
      sourceKind,
      sourceRoots: this.discovery.getSelectedSourceRoots(),
      projectPlans,
      items,
      unavailableSessions,
      unavailableMappings,
      workspaceGroups: Array.from(workspaceGroups.values()),
    }
    this.activeBatchPlans.set(planId, plan)
    // A missing-path workflow may re-preview once per project. Keep a small
    // bounded set of superseded plans so cancelled previews cannot accumulate
    // transcript metadata for the lifetime of the desktop process.
    if (this.activeBatchPlans.size > 8) {
      const oldest = [...this.activeBatchPlans.values()]
        .sort((left, right) => left.createdAt - right.createdAt)[0]
      if (oldest && oldest.planId !== planId) this.activeBatchPlans.delete(oldest.planId)
    }

    const blockedProjects = projectPlans.filter((project) => project.requiresManualSelection)
    const importableItems = items.filter((item) => item.effectiveCwd && item.matchResult.canImport)
    const alreadyImportedCount = items.filter((item) => Boolean(item.existingRec)).length
    return {
      planId,
      planType: 'batch',
      createdAt: plan.createdAt,
      expiresAt: plan.expiresAt,
      sourceKind,
      sourceRoots: plan.sourceRoots,
      totalProjects: projectPlans.length,
      totalSessions: items.length,
      unavailableSessionCount: unavailableSessions.length,
      importableSessionCount: importableItems.length,
      alreadyImportedCount,
      requiresManualSelection: blockedProjects.length > 0,
      canImport: importableItems.length > 0 && blockedProjects.length === 0,
      blockedProjects: blockedProjects.map((project) => ({
        projectKey: project.projectKey,
        displayName: project.displayName,
        originalCwd: project.originalCwd,
        message: project.matchResult.message,
      })),
      projects: projectPlans.map((project) => ({ ...project, matchResult: { ...project.matchResult } })),
      workspaces: plan.workspaceGroups.map((group) => ({ ...group })),
    }
  }

  async confirmAndImportBatch(planId) {
    const active = this.activeBatches.get(planId)
    if (active) return active.result

    const plan = this.activeBatchPlans.get(planId)
    if (!plan) throw new Error('Batch import plan not found or has expired')
    if (Date.now() > plan.expiresAt) {
      this.activeBatchPlans.delete(planId)
      throw new Error('Batch import plan has expired. Please refresh preview.')
    }

    const controller = new AbortController()
    // Register before the import emits progress. Observers may confirm or cancel immediately.
    const result = Promise.resolve().then(() => this.#runBatchImport(plan, controller.signal))
    this.activeBatches.set(planId, { controller, result })
    return result
  }

  async #runBatchImport(plan, signal) {
    const { planId } = plan
    const total = plan.items.length
    const results = []
    let completed = 0
    let importedCount = 0
    let reusedCount = 0
    let failedCount = 0
    try {
      this._emitBatchProgress({ planId, phase: 'started', total, completed: 0, importedCount: 0, reusedCount: 0, failedCount: 0 })
      for (const item of plan.items) {
        let result
        try {
          signal.throwIfAborted()
          if (!item.effectiveCwd || !item.matchResult?.canImport) {
            throw new Error(item.matchResult?.message || '必须先为该原项目选择目标工作区目录')
          }
          const adapter = this.discovery.getAdapter(item.sourceKind)
          if (!adapter) throw new Error(`Unsupported source adapter: ${item.sourceKind}`)
          const safeSessionRef = await this.discovery.assertSafePath(item.sessionRef)
          signal.throwIfAborted()
          const conversation = await adapter.readConversation(safeSessionRef, {
            rootDir: item.sourceRootDir,
            signal,
          })
          signal.throwIfAborted()
          if (!item.fingerprint || conversation.source.sourceFingerprint !== item.fingerprint) {
            throw new Error('源会话在预览后发生变化或无法读取，请重新扫描并预览后再导入')
          }
          const imported = await this.#importPreparedConversation({
            sourceKind: item.sourceKind,
            sessionRef: safeSessionRef,
            fingerprint: item.fingerprint,
            conversation,
            matchResult: item.matchResult,
            effectiveCwd: item.effectiveCwd,
          }, signal)
          result = {
            ...imported,
            itemId: item.itemId,
            projectKey: item.projectKey,
            sessionRef: item.sessionRef,
          }
          if (result.reused) reusedCount++
          else importedCount++
        } catch (error) {
          failedCount++
          if (signal.aborted && (error === signal.reason || error?.cause === signal.reason)) {
            results.push({ ok: false, itemId: item.itemId, projectKey: item.projectKey, sessionRef: item.sessionRef, cancelled: true, error: '批量导入已取消' })
            completed++
            this._emitBatchProgress({ planId, phase: 'cancelled', total, completed, importedCount, reusedCount, failedCount, itemId: item.itemId })
            break
          }
          result = {
            ok: false,
            itemId: item.itemId,
            projectKey: item.projectKey,
            sourceKind: item.sourceKind,
            sourceRootDir: item.sourceRootDir,
            projectRef: item.projectRef,
            sessionRef: item.sessionRef,
            title: item.title,
            projectPath: item.effectiveCwd,
            error: error instanceof Error ? error.message : String(error),
          }
        }
        results.push(result)
        completed++
        this._emitBatchProgress({
          planId,
          phase: 'item-complete',
          total,
          completed,
          importedCount,
          reusedCount,
          failedCount,
          itemId: item.itemId,
          projectKey: item.projectKey,
          sessionRef: item.sessionRef,
          result: sanitizeBatchResult(result),
        })
      }
    } finally {
      this.activeBatches.delete(planId)
      this.activeBatchPlans.delete(planId)
    }

    const firstSuccess = results.find((result) => result?.ok)
    const cancelled = signal.aborted
    const succeeded = new Set(results.filter(result => result.ok).map(result => result.itemId))
    const retryItems = plan.items.filter(item => !succeeded.has(item.itemId))
    const unavailableSessionCount = plan.unavailableSessions.length
    const retrySessions = [
      ...retryItems.map(({ projectKey, sessionRef }) => ({ projectKey, sessionRef })),
      ...plan.unavailableSessions,
    ]
    const retryPreview = retrySessions.length > 0 ? {
      projectRefs: [...new Set(retrySessions.map(item => item.projectKey))],
      sessionRefs: retrySessions,
      manualMappings: {
        ...plan.unavailableMappings,
        ...Object.fromEntries(retryItems.filter(item => item.effectiveCwd)
          .map(item => [item.projectKey, item.effectiveCwd])),
      },
    } : undefined
    const workspaces = []
    const workspaceSeen = new Set()
    for (const result of results) {
      if (!result?.ok || !result.workspaceId || workspaceSeen.has(result.workspaceId)) continue
      workspaceSeen.add(result.workspaceId)
      workspaces.push({ workspaceId: result.workspaceId, projectPath: result.projectPath })
    }
    return {
      ok: failedCount === 0 && !cancelled && unavailableSessionCount === 0,
      planId,
      total,
      completed,
      importedCount,
      reusedCount,
      failedCount,
      unavailableSessionCount,
      cancelled,
      workspaceCount: workspaces.length,
      workspaces,
      firstSessionId: firstSuccess?.sessionId,
      firstWorkspaceId: firstSuccess?.workspaceId,
      results,
      retryPreview,
      message: cancelled
        ? '批量导入已取消，已保留此前完成的会话'
        : failedCount > 0 || unavailableSessionCount > 0
        ? `批量导入完成：成功 ${importedCount + reusedCount} 个，失败 ${failedCount} 个`
          + (unavailableSessionCount ? `，暂时找不到 ${unavailableSessionCount} 个源会话` : '')
        : `批量导入完成：已处理 ${completed} 个会话`
    }
  }

  cancelBatchImport(planId) {
    const active = this.activeBatches.get(planId)
    if (!active) return false
    active.controller.abort()
    return true
  }

  /**
   * Search session content across all adapters.
   */
  async searchContent(query) {
    if (!query || typeof query !== 'string') return []
    this.activeSearchController?.abort()
    const controller = new AbortController()
    this.activeSearchController = controller
    const results = new Set()
    try {
      for (const [, adapter] of this.discovery.adapters.entries()) {
        if (controller.signal.aborted) break
        if (typeof adapter.searchContent === 'function') {
          const matches = await adapter.searchContent(query, {
            signal: controller.signal,
            rootDir: this.discovery.getSourceRoot(adapter.id),
          }).catch(() => [])
          for (const m of matches) results.add(m)
        }
      }
      return Array.from(results)
    } finally {
      if (this.activeSearchController === controller) this.activeSearchController = null
    }
  }

  /**
   * Create an opaque preview plan for user review.
   */
  async createPreviewPlan({ sourceKind, sessionRef, manualProjectCwd }) {
    const adapter = this.discovery.getAdapter(sourceKind)
    if (!adapter) {
      throw new Error(`Unsupported source adapter: ${sourceKind}`)
    }

    const safeSessionRef = await this.discovery.assertSafePath(sessionRef)

    // 1. Read conversation
    const conversation = await adapter.readConversation(safeSessionRef, {
      rootDir: this.discovery.getSourceRoot(sourceKind),
    })
    const fp = conversation.source.sourceFingerprint

    // 2. Match project
    const originalCwd = manualProjectCwd || conversation.project?.originalCwd
    const matchResult = await ProjectMatcher.matchProject(
      {
        originalCwd,
        historicalGitRoot: conversation.project?.gitRoot,
        historicalRemote: conversation.project?.gitRemote,
        historicalRevision: conversation.project?.gitRevision,
        manualCwd: manualProjectCwd,
      },
      this.currentWorkspaceDir,
    )

    // 3. Reconstruct context
    const reconstruction = ContextReconstructor.reconstruct(conversation, {
      revisionChanged: matchResult.revisionChanged,
      currentRevision: matchResult.currentRevision,
    })

    // Never associate an older transcript with a newer source's import receipt.
    if (!fp || await adapter.fingerprint(safeSessionRef).catch(() => '') !== fp) {
      throw new Error('源会话在预览期间发生变化或无法读取，请重新扫描并预览后再导入')
    }
    const existingRec = await this.ledger.findReusableImport(sourceKind, conversation.source.sessionId, fp)

    // 5. Store plan
    const planId = `plan-${randomUUID()}`
    const plan = {
      planId,
      createdAt: Date.now(),
      expiresAt: Date.now() + IMPORT_LIMITS.PLAN_TTL_MS,
      sourceKind,
      sessionRef: safeSessionRef,
      fingerprint: fp,
      conversation,
      matchResult,
      reconstruction,
      existingRec,
      effectiveCwd: matchResult.matchedPath || (matchResult.canImport ? originalCwd : undefined),
    }
    this.activePlans.set(planId, plan)

    const events = Array.isArray(conversation.events) ? conversation.events : []
    const toolCallCount = events.filter((e) => e.type === 'tool_call').length
    const sourceStats = conversation.stats || {}
    const sourcePartial = sourceStats.partial === true
    const sourceSkippedEventCount = (Number.isSafeInteger(sourceStats.malformedEvents) ? sourceStats.malformedEvents : 0)
      + (Number.isSafeInteger(sourceStats.oversizedLineCount) ? sourceStats.oversizedLineCount : 0)
      + (sourceStats.maxEventsReached === true ? 1 : 0)

    // Return sanitized preview model to renderer
    return {
      planId,
      sourceKind,
      sourceDisplayName: adapter.displayName,
      sessionTitle: conversation.conversation?.title || 'Untitled Session',
      messageCount: conversation.messages?.length || events.filter((e) => e.type === 'message').length,
      eventCount: events.length,
      toolCallCount,
      createdAt: conversation.conversation?.startedAt || conversation.conversation?.createdAt,
      updatedAt: conversation.conversation?.endedAt || conversation.conversation?.updatedAt,
      originalCwd: conversation.project?.originalCwd,
      canImport: matchResult.canImport,
      requiresManualSelection: matchResult.requiresManualSelection,
      alreadyImported: Boolean(existingRec),
      reusableSessionId: existingRec?.sessionId,
      sourcePartial,
      sourceSkippedEventCount,
      sourceWarning: sourcePartial
        ? '源日志中有 ' + sourceSkippedEventCount + ' 条超长、损坏或超出导入上限的记录未复制；可读取的历史仍会导入。'
        : undefined,
      matchResult: {
        status: matchResult.status,
        matchedPath: matchResult.matchedPath,
        matchReason: matchResult.matchReason,
        confidence: matchResult.confidence,
        requiresManualSelection: matchResult.requiresManualSelection,
        canImport: matchResult.canImport,
        isExactMatch: matchResult.isExactMatch,
        revisionChanged: matchResult.revisionChanged,
        historicalRevision: matchResult.historicalRevision,
        currentRevision: matchResult.currentRevision,
        message: matchResult.message,
      },
      reconstructionSummary: reconstruction.summary,
      previewPromptSnippet: reconstruction.promptText ? reconstruction.promptText.slice(0, 1500) : '',
      eventsPreview: events.slice(0, 20).map((e) => {
        const redactedArgs = Redactor.redactObject(e.toolArgs ?? {})
        const toolPreview = e.toolName ? e.toolName + '(' + JSON.stringify(redactedArgs) + ')' : ''
        return {
          sequence: e.sequence,
          type: e.type,
          role: e.role,
          contentPreview: Redactor.redact(e.content || toolPreview).slice(0, 120),
          toolName: e.toolName,
          sourceTimestamp: e.sourceTimestamp,
        }
      }),
    }
  }

  /**
   * Confirm and execute the import plan.
   */
  async confirmAndImport(planId) {
    const plan = this.activePlans.get(planId)
    if (!plan) {
      throw new Error('Import plan not found or has expired')
    }
    if (Date.now() > plan.expiresAt) {
      this.activePlans.delete(planId)
      throw new Error('Import plan has expired. Please refresh preview.')
    }

    try {
      const result = await this.#importPreparedConversation(plan)
      this.activePlans.delete(planId)
      return result
    } catch (error) {
      if (error instanceof ChangedImportSourceError) this.activePlans.delete(planId)
      throw error
    }
  }

  async #importPreparedConversation(plan, signal) {
    const { sourceKind, sessionRef, fingerprint, effectiveCwd, conversation, matchResult } = plan
    const adapter = this.discovery.getAdapter(sourceKind)

    if (!effectiveCwd || !matchResult.canImport) {
      throw new Error('Cannot import session: ' + (matchResult.message || 'Target project path is invalid or missing'))
    }

    // The preview holds an in-memory snapshot. External agents may still be
    // writing the source log while the user reviews it, so reject a stale
    // snapshot instead of silently importing history that no longer matches
    // the selected row, even if its size and timestamp were preserved.
    if (fingerprint && typeof adapter?.fingerprint === 'function') {
      const latestFingerprint = await adapter.fingerprint(sessionRef, { signal }).catch(() => '')
      signal?.throwIfAborted()
      if (latestFingerprint !== fingerprint) {
        throw new ChangedImportSourceError('源会话在预览后发生变化，请重新扫描并预览后再导入')
      }
    }

    const importId = `imp-${Date.now()}-${randomUUID().slice(0, 8)}`
    const sourceSessionId = conversation.source?.sessionId || sessionRef
    const requestedSessionId = makeImportSessionId(importId)

    // Once admitted by the ledger, let the Host write and its receipt settle together.
    const beginRecord = await this.ledger.beginImport({
      importId,
      sourceKind,
      sourceSessionId,
      sourceFingerprint: fingerprint,
      workspaceId: '',
      sessionId: requestedSessionId,
      eventCount: conversation.events?.length || 0,
    }, { signal })
    const effectiveImportId = beginRecord.importId || importId
    const effectiveSessionId = beginRecord.sessionId || makeImportSessionId(effectiveImportId)

    // The Desktop runtime can verify or repair a recorded target without changing its ID.
    // Legacy in-process and web adapters cannot verify persisted sessions on replay.
    if (beginRecord.status === LEDGER_STATUS.SUCCEEDED && beginRecord.sessionId && !this.bridge.canVerifyPersistedImport) {
      return {
        ok: true,
        importId: beginRecord.importId,
        workspaceId: beginRecord.workspaceId,
        sessionId: beginRecord.sessionId,
        targetSessionId: beginRecord.sessionId,
        projectPath: effectiveCwd,
        projectName: conversation.project?.displayName || effectiveCwd.split(/[\\/]/).pop() || 'Workspace',
        sessionTitle: conversation.conversation?.title || 'Imported Session',
        importedEventCount: beginRecord.eventCount || conversation.events?.length || 0,
        sourcePartial: Boolean(conversation.stats?.partial),
        importTruncated: false,
        reused: true,
        message: '已复用之前导入的会话',
      }
    }

    // The Host detaches each freshly flushed session. A second publish of the
    // same target may therefore race the first or attempt to create a cold ID.
    const pending = this.importsInFlight.get(effectiveSessionId)
    if (pending) {
      if (pending.cwd !== effectiveCwd) throw new Error('This import is already targeting a different project directory.')
      const result = await pending.result
      return { ...result, reused: true, message: '已复用之前导入的会话' }
    }
    const result = this._publishSession(plan, effectiveImportId, effectiveSessionId, sourceSessionId)
    this.importsInFlight.set(effectiveSessionId, { cwd: effectiveCwd, result })
    try {
      return await result
    } finally {
      this.importsInFlight.delete(effectiveSessionId)
    }
  }

  async _publishSession({ effectiveCwd, conversation, sourceKind, fingerprint }, effectiveImportId, effectiveSessionId, sourceSessionId) {
    const bridgeResult = await this.bridge.importConversationSession({
      projectCwd: effectiveCwd,
      conversation,
      importId: effectiveImportId,
      sessionId: effectiveSessionId,
      title: conversation.conversation?.title || 'Imported Session',
    })

    if (!bridgeResult.ok) {
      await this.ledger.failImport({
        sourceKind,
        sourceSessionId,
        sourceFingerprint: fingerprint,
        error: bridgeResult.error || 'Unknown bridge error',
      })
      throw new Error(`Failed to import conversation: ${bridgeResult.error || 'Unknown bridge error'}`)
    }

    // 3. Commit to Ledger upon verification
    await this.ledger.commitImport({
      importId: effectiveImportId,
      sourceKind,
      sourceSessionId,
      sourceFingerprint: fingerprint,
      workspaceId: bridgeResult.workspaceId || '',
      sessionId: bridgeResult.sessionId,
      eventCount: bridgeResult.importedEventCount || conversation.events?.length || 0,
      transcriptHash: bridgeResult.transcriptHash,
    })

    return {
      ok: true,
      importId: effectiveImportId,
      workspaceId: bridgeResult.workspaceId,
      sessionId: bridgeResult.sessionId,
      targetSessionId: bridgeResult.sessionId,
      projectPath: effectiveCwd,
      projectName: conversation.project?.displayName || (effectiveCwd ? effectiveCwd.split(/[\\/]/).pop() : 'Workspace'),
      sessionTitle: bridgeResult.title || conversation.conversation?.title || 'Imported Session',
      importedEventCount: bridgeResult.importedEventCount,
      sourcePartial: Boolean(conversation.stats?.partial),
      importTruncated: Boolean(bridgeResult.importTruncated),
      transcriptHash: bridgeResult.transcriptHash,
      ...(bridgeResult.reused ? { reused: true, message: '已复用之前导入的会话' }
        : { message: '已成功创建工作区及会话并完成历史记录导入' }),
    }
  }
}

function sessionIdFromRef(value) {
  return String(value || '')
    .split(/[\\/]/u)
    .pop()
    .replace(/(?:\.jsonl(?:\.zst)?|\.json)$/iu, '')
}

function normalizePathKey(value) {
  return String(value || '').replace(/[\\/]+/gu, '/').replace(/\/$/u, '').toLowerCase()
}

function resolveManualMapping(mappings, projectKey, projectRef) {
  if (!mappings || typeof mappings !== 'object') return undefined
  const candidate = mappings[projectKey] ?? mappings[projectRef]
  return typeof candidate === 'string' && candidate.trim() ? candidate : undefined
}

function publicMatchResult(matchResult = {}) {
  return {
    status: matchResult.status,
    matchedPath: matchResult.matchedPath,
    matchReason: matchResult.matchReason,
    confidence: matchResult.confidence,
    requiresManualSelection: matchResult.requiresManualSelection,
    canImport: matchResult.canImport,
    isExactMatch: matchResult.isExactMatch,
    revisionChanged: matchResult.revisionChanged,
    historicalRevision: matchResult.historicalRevision,
    currentRevision: matchResult.currentRevision,
    message: matchResult.message,
  }
}

function sanitizeBatchResult(result) {
  if (!result || typeof result !== 'object') return undefined
  return {
    ok: result.ok === true,
    reused: result.reused === true,
    cancelled: result.cancelled === true,
    sessionId: result.sessionId,
    workspaceId: result.workspaceId,
    projectPath: result.projectPath,
    sessionTitle: result.sessionTitle || result.title,
    importedEventCount: result.importedEventCount,
    error: result.error,
  }
}

function makeImportSessionId(importId) {
  const normalized = String(importId || '').replace(/[^a-zA-Z0-9._:-]/gu, '-').slice(0, 112)
  return `import-${normalized || randomUUID().slice(0, 24)}`
}
