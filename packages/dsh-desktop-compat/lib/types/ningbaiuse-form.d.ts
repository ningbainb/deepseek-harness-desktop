type FieldKind = 'text' | 'choice' | 'checkbox' | 'radio';
export interface FieldRequest {
    kind: FieldKind;
    label: string;
    value?: string;
}
/** Extract the label and value separately. Quoted text stays opaque to directional words. */
export declare function fieldRequest(goal: string): FieldRequest | undefined;
export declare function matchesField(request: FieldRequest, row: string): boolean;
/** Verify the fields of a grounded mutation against the instruction before any native action. */
export declare function permitsField(request: FieldRequest, method: string, args: Record<string, unknown>): boolean;
export {};
