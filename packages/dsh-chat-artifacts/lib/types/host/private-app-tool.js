import { defineTool } from "./private-app-sdk.js";
import { McpAppError } from "../core/mcp-apps.js";
import { appIdValid, privateAppDefinition, PRIVATE_APP_TOOL, privateAppKinds } from "../core/private-app.js";
import { registerPrivateAppRoutes } from "./private-app-routes.js";
import { privateAppOwner, PrivateAppStore } from "./private-app-store.js";
export function mountPrivateApps(ctx) {
    const store = new PrivateAppStore();
    ctx.inject(['webServer', 'userScope'], scoped => {
        scoped.effect(() => registerPrivateAppRoutes(scoped, store), 'chat-artifacts: private apps routes');
        scoped.effect(() => scoped.tools.register(defineTool({
            name: PRIVATE_APP_TOOL,
            description: 'Create an inline private app for a personal ledger, countdown timer, checklist, Kanban board or flashcards. Use appId with the current revision to update its title or description while retaining all stored data. App data stays local and is not read by this tool.',
            parameters: {
                kind: { type: 'string', required: true, enum: privateAppKinds },
                title: { type: 'string', required: true, description: 'Short title in the user’s language' },
                description: { type: 'string', description: 'Optional short instructions for using the app' },
                appId: { type: 'string', description: 'Existing private app ID from a prior tool result' },
                revision: { type: 'integer', description: 'Current revision of the existing app' },
            },
            output: {
                schema: { type: 'object', additionalProperties: true },
                render: (_args, value) => [{ type: 'text', text: 'Private app ' + value.title + ' (' + value.appId + ', revision ' + value.revision + ') is ready.' }],
                presentationMeta: (_args, value) => value,
            },
            async execute(args, execution) {
                execution.signal.throwIfAborted();
                const owner = privateAppOwner(scoped);
                const agent = execution.agent;
                const scope = scoped.userScope.currentScope() ?? scoped.userScope.desktopScope();
                if (!agent || !scope || !scoped.userScope.canAccess(scope, { kind: 'session', sessionId: agent.session.id }).allowed) {
                    throw new McpAppError(-32001, 'App creation requires an authorized local conversation');
                }
                const definition = privateAppDefinition(args);
                if (args.appId === undefined)
                    return { ...(await store.create(owner, definition)).card };
                if (!appIdValid(args.appId) || typeof args.revision !== 'number' || !Number.isSafeInteger(args.revision) || args.revision < 1) {
                    throw new McpAppError(-32602, 'An app ID and its current revision are required');
                }
                return { ...(await store.revise(owner, args.appId, definition, args.revision)).card };
            },
        })), 'chat-artifacts: private app tool');
    });
    ctx.effect(() => () => store.close(), 'chat-artifacts: private app database');
    return store;
}
