/** Constraints from the admitted request. Native accessibility rows provide every locator. */
export declare function plannedControls(goal: string): {
    goal: string;
    note: (visible: string, group: string) => string | undefined;
    locator: (id: string) => string | undefined;
    unique: (key: string | undefined, incomplete?: boolean) => boolean;
};
/** Planned mutations use one fresh control and an explicit value from the user's request. */
export declare function allowsPlannedAction(goal: string, method: string, args: Record<string, unknown>, provider?: string): boolean;
