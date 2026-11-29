export function selectPluginPresentation(available) {
    if (available.native === 'full')
        return { primary: 'native' };
    const next = available.schema ? 'schema' : available.island ? 'island' : available.web ? 'web' : 'unavailable';
    return available.native === 'partial' ? { primary: 'native', secondary: next } : { primary: next };
}
