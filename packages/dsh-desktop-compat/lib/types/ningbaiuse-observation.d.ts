/** A view of an already rendered, authorized native observation. References belong to the driver. */
export interface ObservationOptions {
    query?: string;
    offset?: number;
    limit?: number;
}
export declare const MAX_OBSERVATION_ROWS = 40;
/** Match only explicit native formats. Unknown output, notices and image blocks remain with their provider. */
export declare function projectObservation(text: string, options?: ObservationOptions): string;
