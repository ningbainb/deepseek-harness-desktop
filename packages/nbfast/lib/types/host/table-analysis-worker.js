import { parentPort, workerData } from 'node:worker_threads';
import { summarizeTable } from "./table-analysis-engine.js";
import { TableInputError } from "./table-analysis-types.js";
const { bytes, format, params } = workerData;
try {
    parentPort?.postMessage(await summarizeTable(bytes, format, params));
}
catch (error) {
    if (error instanceof TableInputError) {
        parentPort?.postMessage({ ok: false, error: error.message, ...(error.column === undefined ? {} : { column: error.column }) });
    }
    else {
        parentPort?.postMessage({ ok: false, error: error instanceof RangeError && error.message === 'table-column-limit'
                ? 'table-column-limit' : 'table-analysis-failed' });
    }
}
