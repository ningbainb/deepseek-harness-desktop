/** Aggregate only sessions registered to the authenticated desktop reader. */
export function readOwnerDelegatedCost(ctx, summarize) {
    const authority = ctx.get('userScope', false);
    if (authority === undefined)
        return undefined;
    const scope = authority.currentScope();
    if (scope?.source !== 'desktop' || scope.principalId !== authority.desktopScope()?.principalId
        || !authority.canAccess(scope, { kind: 'principal', principalId: scope.principalId }).allowed) {
        return undefined;
    }
    const controllerIds = new Set();
    for (const session of authority.snapshot().sessions) {
        if (session.createdByPrincipalId === scope.principalId)
            controllerIds.add(session.sessionId);
    }
    if (controllerIds.size === 0)
        return undefined;
    return summarize(controllerIds);
}
