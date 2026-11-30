/** Recognize target-seeking requests only. Other tasks retain the provider's complete observation. */
export declare function isTargetRequest(text: string): boolean;
export declare function intentMatcher(goal: string): (((label: string) => 1 | 0) & {
    field: import("./ningbaiuse-form.ts").FieldRequest;
    requiredNumber: undefined;
}) | (((label: string, group: string) => number) & {
    field: undefined;
    requiredNumber: string | undefined;
});
