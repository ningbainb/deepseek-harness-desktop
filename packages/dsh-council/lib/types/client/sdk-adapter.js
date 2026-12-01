export function councilEventSource(ctx, id) {
    const sessions = ctx.get('sessions', false);
    return sessions?.binding(id)?.eventSource;
}
