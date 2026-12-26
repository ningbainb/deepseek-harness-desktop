export declare const councilCommand = "council";
export declare const councilUsageService = "communityCouncilUsage";
export declare const memberLimit = 3;
export type CouncilMode = 'quick' | 'deep' | 'debate';
export type CouncilRole = 'member' | 'red' | 'blue' | 'reviewer' | 'chair';
export type ProposalId = 'A' | 'B' | 'C';
export type CouncilPhase = 'answer' | 'review' | 'verdict';
export interface ModelRoute {
    provider: string;
    model: string;
}
export interface CouncilInput {
    mode: CouncilMode;
    question: string;
    routes?: ModelRoute[];
}
export interface CouncilProposal {
    id: ProposalId;
    role: 'member' | 'red' | 'blue';
    text: string;
}
export interface CouncilReview {
    from: ProposalId;
    ranking: ProposalId[];
    text: string;
}
export interface CouncilResult {
    mode: CouncilMode;
    conclusion: string;
    consensus: string[];
    differences: string[];
    proposals: CouncilProposal[];
    reviews: CouncilReview[];
    singleModel: boolean;
    synthesized: boolean;
    unavailable: number;
}
export declare function seatsFor(mode: CouncilMode): number;
export declare function validRoute(route: ModelRoute): boolean;
export declare function routeKey(route: ModelRoute): string;
export declare function parseCouncilInput(source: string): CouncilInput | undefined;
export declare function jsonObject(text: string): Record<string, unknown> | undefined;
export declare function statementList(value: unknown): string[];
/** The SDK persists the command outcome and the keyed renderer reconstructs it on replay. */
export declare function encodeCouncilResult(result: CouncilResult): string;
export declare function decodeCouncilResult(text: string | undefined): CouncilResult | undefined;
