export type GoalPlan = {
    kind: 'ordered';
    steps: string[];
    index: number;
    verification?: string;
} | {
    kind: 'planned';
    goal: string;
} | {
    kind: 'blocked';
};
/** Split only user-authored ordering outside quoted labels and values. A
 * free-form workflow keeps its full intent for the model's bounded native view. */
export declare function planGoal(goal: string): GoalPlan | undefined;
