export const highlightColors = [
  ['黄色', [1, 0.79, 0.21]],
  ['绿色', [0.40, 0.80, 0.39]],
  ['蓝色', [0.34, 0.68, 0.98]],
  ['粉色', [0.98, 0.49, 0.67]],
  ['紫色', [0.70, 0.54, 0.94]],
];

export const defaultHighlightColor = highlightColors[0][1];
export const colorCss = (color) => color.map((value) => Math.round(value * 255)).join(' ');
export const isHighlight = (item) => item?.kind === 'highlight' || item?.kind === 'text';
