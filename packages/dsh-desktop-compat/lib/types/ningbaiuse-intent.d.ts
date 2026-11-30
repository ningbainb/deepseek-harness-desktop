/** Recognize target-seeking requests only. Other tasks retain the provider's complete observation. */
export declare function isTargetRequest(text: string): boolean;
export declare function intentMatcher(goal: string): ((label: string, group: string) => number) & {
    requiredNumber: string | undefined;
};
