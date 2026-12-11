import { randomUUID } from 'node:crypto';
import { defineTool } from "./private-app-sdk.js";
import { McpAppError } from "../core/mcp-apps.js";
import { appIdValid, privateAppDefinition, PRIVATE_APP_TOOL, privateAppKinds } from "../core/private-app.js";
import { keepsTableFields, newRowKey, tableCells, tableTypes } from "../core/private-table.js";
import { registerPrivateAppRoutes } from "./private-app-routes.js";
import { privateAppOwner, PrivateAppStore } from "./private-app-store.js";
export function mountPrivateApps(ctx) {
    const store = new PrivateAppStore();
    ctx.inject(['webServer', 'userScope'], scoped => {
        scoped.effect(() => registerPrivateAppRoutes(scoped, store), 'chat-artifacts: private apps routes');
        scoped.effect(() => scoped.tools.register(defineTool({
            name: PRIVATE_APP_TOOL,
            description: 'Create a private local mini-app. Use table for custom forms with searchable records and numeric totals. To revise use appId and current revision. This tool cannot read or write saved records.',
            parameters: {
                kind: { type: 'string', required: true, enum: privateAppKinds },
                title: { type: 'string', required: true, description: 'Short title in the user’s language' },
                description: { type: 'string', description: 'Optional short instructions for using the app' },
                appId: { type: 'string', description: 'Existing private app ID from a prior tool result' },
                revision: { type: 'integer', description: 'Current revision of the existing app' },
                fields: {
                    type: 'array', description: 'Table only. 1-12 fields. Keep existing IDs and types when renaming, reordering or adding fields.',
                    items: {
                        type: 'object', additionalProperties: false, properties: {
                            id: { type: 'string', required: true, description: 'Stable lowercase ID such as cost' },
                            label: { type: 'string', required: true, description: 'Unique label in the user’s language' },
                            type: { type: 'string', required: true, enum: tableTypes },
                        },
                    },
                },
                draft: {
                    type: 'object', additionalProperties: true,
                    description: 'Optional proposed table row keyed by field ID. Dates YYYY-MM-DD, numbers up to 2 decimals, check boolean. User reviews and saves locally.',
                },
            },
            output: {
                schema: { type: 'object', additionalProperties: true },
                render: (_args, value) => [{ type: 'text', text: 'Private app ' + value.title + ' (' + value.appId + ', revision ' + value.revision
                            + ') is ready.' + (value.draft ? ' Proposed row awaits user review and has not been saved.' : '') }],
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
                let previous;
                if (args.appId !== undefined || args.revision !== undefined) {
                    if (!appIdValid(args.appId) || typeof args.revision !== 'number' || !Number.isSafeInteger(args.revision) || args.revision < 1) {
                        throw new McpAppError(-32602, 'An app ID and its current revision are required');
                    }
                    previous = (await store.describe(owner, args.appId)).card;
                    if (previous.revision !== args.revision || previous.kind !== args.kind)
                        throw new McpAppError(-32009, 'App revision or kind mismatch');
                }
                const definition = privateAppDefinition({ ...previous, ...args });
                if (previous?.fields && !keepsTableFields(previous.fields, definition.fields)) {
                    throw new McpAppError(-32602, 'Keep each existing field ID and type');
                }
                if (args.draft && !definition.fields)
                    throw new McpAppError(-32602, 'Draft rows require a table');
                const draft = args.draft ? { key: newRowKey(randomUUID()), value: tableCells(definition.fields, args.draft) } : undefined;
                execution.signal.throwIfAborted();
                if (previous && (privateAppOwner(scoped) !== owner
                    || !scoped.userScope.canAccess(scope, { kind: 'session', sessionId: agent.session.id }).allowed)) {
                    throw new McpAppError(-32001, 'App changes require an authorized local conversation');
                }
                const card = !previous ? (await store.create(owner, definition)).card
                    : JSON.stringify(privateAppDefinition(previous)) === JSON.stringify(definition) ? previous
                        : (await store.revise(owner, previous.appId, definition, previous.revision)).card;
                return { ...card, ...(draft ? { draft } : {}) };
            },
        })), 'chat-artifacts: private app tool');
    });
    ctx.effect(() => () => store.close(), 'chat-artifacts: private app database');
    return store;
}
