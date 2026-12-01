import { defineTool } from '@deepseek-ai/dsh-tools';
import { normalizeWorkbookDraft } from "../core/office-drafts.js";
import { CHAT_ARTIFACTS_XLSX_TOOL_NAME } from "../invariant.js";
const title = { type: 'string', required: true, description: 'File title and suggested filename without extension.' };
const rows = {
    type: 'array',
    required: true,
    description: 'Worksheet rows. At most 2000 rows, 64 columns, 30000 cells and 512 KiB of row data. Use {} for a blank cell or one property text, number, boolean or formula.',
    items: {
        type: 'array',
        items: {
            type: 'object',
            additionalProperties: false,
            properties: {
                text: { type: 'string' },
                number: { type: 'number' },
                boolean: { type: 'boolean' },
                formula: { type: 'string', description: 'Begins with =. Use arithmetic, comparisons, local A1 references, SUM, AVERAGE, COUNT, COUNTA, MIN, MAX, ROUND, ABS, IF, AND or OR.' },
            },
        },
    },
};
const validations = {
    type: 'array',
    description: 'Up to 32 optional dropdown rules with one local A1 range and up to 32 literal choices each.',
    items: {
        type: 'object',
        additionalProperties: false,
        properties: {
            range: { type: 'string', required: true },
            choices: { type: 'array', required: true, items: { type: 'string' } },
        },
    },
};
export function registerOfficeTools(ctx) {
    ctx.effect(() => ctx.tools.register(defineTool({
        name: CHAT_ARTIFACTS_XLSX_TOOL_NAME,
        description: 'Deliver an editable Excel workbook (.xlsx) with native formulas and dropdowns in the current conversation.',
        parameters: { title, rows, validations },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { title, rows, validations } },
            render: (_args, value) => [{ type: 'text', text: 'Editable Excel workbook "' + value.title + '" is ready to download in the conversation.' }],
            presentationMeta: (_args, value) => value,
        },
        async execute(args, exec) {
            exec.signal.throwIfAborted();
            const session = exec.agent?.session;
            if (!session || ctx.sessions.get(session.id) !== session)
                throw new Error('Creating an Excel workbook requires the current session to be live.');
            return normalizeWorkbookDraft(args);
        },
        presentCall: args => ({ card: 'generic', title: 'Create Excel workbook', rawInput: { title: args.title } }),
    })), 'dsh-chat-artifacts: Excel workbook tool');
}
