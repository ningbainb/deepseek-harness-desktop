export function visualizationFrameConfig() {
    const data = document.querySelector('#dsh-visualization-data')?.textContent;
    if (!data)
        return undefined;
    try {
        return JSON.parse(data);
    }
    catch {
        return undefined;
    }
}
export function reportVisualization(token, ready) {
    window.parent.postMessage({ token, ready }, '*');
}
