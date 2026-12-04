const EDITABLE_FIELDS = ['pinnedModels', 'providerOrder', 'disabledProviders'];
const PERSISTED_FIELDS = [...EDITABLE_FIELDS, 'recentModels'];
function differs(field, left, right) {
    return JSON.stringify(left[field]) !== JSON.stringify(right[field]);
}
function editedFields(draft) {
    return draft.reset ? PERSISTED_FIELDS : EDITABLE_FIELDS.filter(field => differs(field, draft.value, draft.baseline));
}
function copyFields(destination, source, fields) {
    return { ...destination, ...Object.fromEntries(fields.map(field => [field, source[field]])) };
}
function preferenceMutations(config, fields) {
    return fields.map(field => ({
        op: 'set',
        path: [field],
        value: config[field].map(entry => typeof entry === 'string' ? entry : { ...entry }),
    }));
}
/** Capture current values for new edits and retain the baseline for pending ones. */
export function editModelPreferences(live, value, previous) {
    if (previous?.reset)
        return { ...previous, value };
    return { baseline: previous ? copyFields(live, previous.baseline, editedFields(previous)) : live, value };
}
/** Return both drafts to the editor after a refused commit, keeping the earliest baseline per field. */
export function mergeRefusedModelPreferences(live, submitted, later) {
    if (!later)
        return submitted;
    const submittedFields = editedFields(submitted);
    const laterFields = editedFields(later);
    return {
        ...submitted,
        baseline: copyFields(copyFields(live, later.baseline, laterFields), submitted.baseline, submittedFields),
        value: copyFields(copyFields(live, submitted.value, submittedFields), later.value, laterFields),
    };
}
/** Overlay pending edits on the latest preferences and flag overlapping writes. */
export function planModelPreferencesSave(live, draft) {
    const fields = editedFields(draft);
    const changed = fields.filter(field => differs(field, draft.value, live));
    return {
        value: copyFields(live, draft.value, fields),
        conflict: changed.some(field => differs(field, draft.baseline, live)),
        operations: preferenceMutations(draft.value, draft.reset ? fields : changed),
    };
}
export function persistModelPreferencesConfig(form, config, revision) {
    return form.mutate(preferenceMutations(config, PERSISTED_FIELDS), revision);
}
