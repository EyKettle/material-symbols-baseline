export const PARAM_NAMES = [
  "scale",
  "dx",
  "dy",
  "advance",
  "ascent",
  "descent",
  "lineGap",
  "capHeight",
  "xHeight",
  "winAscent",
  "winDescent",
];
export const AXIS_NAMES = ["FILL", "GRAD", "opsz", "wght"];
export const AXIS_CSS = {
  FILL: "--axis-fill",
  GRAD: "--axis-grad",
  opsz: "--axis-opsz",
  wght: "--axis-wght",
};
export const PARAM_LIMITS = {
  scale: [0.25, 4],
  dx: [-2000, 2000],
  dy: [-2000, 2000],
  advance: [0, 4000],
  ascent: [-1000, 4000],
  descent: [-4000, 1000],
  lineGap: [-1000, 2000],
  capHeight: [0, 4000],
  xHeight: [0, 4000],
  winAscent: [0, 5000],
  winDescent: [0, 5000],
};
export const BASE_PARAMS = {
  scale: 1.2,
  dx: -96,
  dy: -214,
  advance: 960,
  ascent: 842,
  descent: -118,
  lineGap: 0,
  capHeight: 724,
  xHeight: 724,
  winAscent: 968,
  winDescent: 231,
};
export const DEMO_ICON_NAMES = [
  "home",
  "settings",
  "search",
  "info",
  "square",
  "bolt",
  "menu",
  "favorite",
  "download",
  "person",
];
export const DEFAULT_RULERS = {
  baseline: true,
  cap: true,
  x: true,
  middle: true,
  cjk: true,
  iconMetrics: true,
  iconInk: true,
  em: true,
  advance: true,
};
export const RULER_INPUTS = {
  baseline: "ruler-baseline",
  cap: "ruler-cap",
  x: "ruler-x",
  middle: "ruler-middle",
  cjk: "ruler-cjk",
  iconMetrics: "ruler-icon-metrics",
  iconInk: "ruler-icon-ink",
  em: "ruler-em",
  advance: "ruler-advance",
};

export const SVG_NS = "http://www.w3.org/2000/svg";
export const MAX_UPLOADED_FONTS = 8;
export const MAX_UPLOADED_BUFFER_BYTES = 64 * 1024 * 1024;
export const MAX_REFERENCE_FACES = 16;
