const TOKEN = /\s*(\$?[A-Z]{1,3}\$?[1-9]\d*|[A-Z][A-Z0-9]*|(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?|<=|>=|<>|[+\-*/^<>=(),:])/iy;
const CELL = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)$/u;
const FUNCTIONS = new Set(['SUM', 'AVERAGE', 'COUNT', 'COUNTA', 'MIN', 'MAX', 'ROUND', 'ABS', 'IF', 'AND', 'OR']);
const COMPARISON = new Set(['=', '<', '>', '<=', '>=', '<>']);
const ADDITION = new Set(['+', '-']);
const PRODUCT = new Set(['*', '/']);
const POWER = new Set(['^']);
const NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?$/u;
export const WORKBOOK_ROW_LIMIT = 2000;
export const WORKBOOK_COLUMN_LIMIT = 64;
function cellPosition(value) {
    const match = CELL.exec(value);
    if (!match)
        return undefined;
    let column = 0;
    for (const letter of match[2])
        column = column * 26 + letter.charCodeAt(0) - 64;
    const row = Number(match[4]);
    return column <= WORKBOOK_COLUMN_LIMIT && row <= WORKBOOK_ROW_LIMIT ? { column, row } : undefined;
}
export function normalizeSheetRange(value) {
    const range = value.trim().toUpperCase();
    const endpoints = range.split(':');
    const start = cellPosition(endpoints[0]);
    const stop = cellPosition(endpoints[1] ?? endpoints[0]);
    if (!start || !stop || endpoints.length > 2 || range.includes('$') || start.row > stop.row || start.column > stop.column) {
        throw new Error('Use a forward A1 range within the workbook row and column limits.');
    }
    return range;
}
export function normalizeSpreadsheetFormula(value) {
    const source = value.trim().toUpperCase();
    if (source.length < 2 || source.length > 160 || !source.startsWith('='))
        throw new Error('Use an Excel formula beginning with = and at most 160 characters.');
    const invalid = () => new Error('Unsupported spreadsheet formula. Use arithmetic, comparisons, local A1 references and the documented functions.');
    const tokens = [];
    TOKEN.lastIndex = 1;
    while (TOKEN.lastIndex < source.length) {
        const token = TOKEN.exec(source)?.[1];
        if (!token)
            throw invalid();
        tokens.push(token);
    }
    let cursor = 0;
    const peek = () => tokens[cursor] ?? '';
    const consume = (expected) => {
        if (peek() !== expected)
            return false;
        cursor += 1;
        return true;
    };
    const requireToken = (expected) => {
        if (!consume(expected))
            throw invalid();
    };
    const operands = (next, operators) => {
        next();
        while (operators.has(peek())) {
            cursor += 1;
            next();
        }
    };
    const expression = () => operands(sum, COMPARISON);
    const sum = () => operands(product, ADDITION);
    const product = () => operands(power, PRODUCT);
    const power = () => operands(unary, POWER);
    const unary = () => {
        while (consume('+') || consume('-')) { /* consume unary signs */ }
        atom();
    };
    const argument = () => {
        if (cellPosition(peek()) && tokens[cursor + 1] === ':') {
            cursor += 2;
            if (!cellPosition(peek()))
                throw invalid();
            cursor += 1;
            return;
        }
        expression();
    };
    const atom = () => {
        if (consume('(')) {
            expression();
            requireToken(')');
            return;
        }
        const token = peek();
        cursor += 1;
        if (cellPosition(token) || (NUMBER.test(token) && Number.isFinite(Number(token))) || token === 'TRUE' || token === 'FALSE')
            return;
        if (!FUNCTIONS.has(token))
            throw invalid();
        requireToken('(');
        let count = 0;
        do {
            if (token === 'IF' || token === 'ROUND' || token === 'ABS')
                expression();
            else
                argument();
            count += 1;
        } while (consume(','));
        requireToken(')');
        const arity = token === 'IF' ? 3 : token === 'ROUND' ? 2 : token === 'ABS' ? 1 : undefined;
        if (arity !== undefined && count !== arity)
            throw invalid();
    };
    expression();
    if (cursor !== tokens.length)
        throw invalid();
    return '=' + tokens.join('');
}
