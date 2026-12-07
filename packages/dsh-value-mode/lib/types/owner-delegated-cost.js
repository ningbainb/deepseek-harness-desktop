function currentDesktopReader(ctx) {
    const authority = ctx.get('userScope', false);
    if (authority === undefined)
        return undefined;
    const scope = authority.currentScope();
    if (scope?.source !== 'desktop' || scope.principalId !== authority.desktopScope()?.principalId
        || !authority.canAccess(scope, { kind: 'principal', principalId: scope.principalId }).allowed) {
        return undefined;
    }
    return { authority, principalId: scope.principalId };
}
/** Aggregate only sessions registered to the authenticated desktop reader. */
export function readOwnerDelegatedCost(ctx, summarize) {
    const reader = currentDesktopReader(ctx);
    if (!reader)
        return undefined;
    const { authority, principalId } = reader;
    const controllerIds = new Set();
    for (const session of authority.snapshot().sessions) {
        if (session.createdByPrincipalId === principalId)
            controllerIds.add(session.sessionId);
    }
    if (controllerIds.size === 0)
        return undefined;
    return summarize(controllerIds);
}
export function readOwnerDelegatedTaskCost(ctx, sessionId, messageId, summarize) {
    const reader = currentDesktopReader(ctx);
    if (!reader)
        return undefined;
    const { authority, principalId } = reader;
    if (!authority.snapshot().sessions.some(session => session.sessionId === sessionId && session.createdByPrincipalId === principalId)) {
        return undefined;
    }
    return summarize(sessionId, messageId);
}
