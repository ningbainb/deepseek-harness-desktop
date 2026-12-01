import { init, use } from 'echarts/core';
import { BarChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { readChartSpec } from "../core/visualization.js";
import { reportVisualization, visualizationFrameConfig } from "./visualization-frame.js";
const config = visualizationFrameConfig();
const model = config && readChartSpec(config.source);
const container = document.querySelector('#dsh-visualization');
if (config && model && container) {
    try {
        use([BarChart, LineChart, PieChart, ScatterChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, SVGRenderer]);
        const chart = init(container, config.dark ? 'dark' : undefined, { renderer: 'svg' });
        const pie = model.type === 'pie';
        const scatter = model.type === 'scatter';
        chart.setOption({
            animation: false,
            backgroundColor: 'transparent',
            ...(model.title ? { title: { text: model.title } } : {}),
            tooltip: { trigger: pie || scatter ? 'item' : 'axis', renderMode: 'richText', confine: true },
            legend: { type: 'scroll', bottom: 2 },
            ...(!pie ? {
                grid: { containLabel: true, top: model.title ? 54 : 25, right: 20, left: 12, bottom: 52 },
                xAxis: { name: model.xLabel, type: scatter ? 'value' : 'category', data: model.labels },
                yAxis: { name: model.yLabel, type: 'value' },
            } : {}),
            series: model.series.map(series => ({
                name: series.name, type: model.type,
                data: pie ? series.values.map((value, index) => ({ value: value ?? 0, name: model.labels[index] })) : series.values,
            })),
        });
        const size = new ResizeObserver(() => chart.resize());
        size.observe(container);
        window.addEventListener('pagehide', () => { size.disconnect(); chart.dispose(); }, { once: true });
        reportVisualization(config.token, true);
    }
    catch {
        reportVisualization(config.token, false);
    }
}
else if (config)
    reportVisualization(config.token, false);
