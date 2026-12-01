#!/usr/bin/env node
/**
 * 设计令牌守卫
 *
 * 拦两类回归：
 *   1. 业务代码重新写具体色阶类名（bg-amber-50 / text-emerald-600 …），绕过 tone-* 令牌层；
 *   2. 重新使用不存在的 `*-error` 类名（--color-error 从未定义）。
 *
 * 为什么需要它：上游主题曾覆写了 14 个 Tailwind 色族，
 * 「按 AGENTS.md 写 bg-amber-50/85」实际渲染成 #ffffdb 亮柠檬黄而不是 #fffbeb。
 * 只要还有代码直接写色阶类名，规范与视觉就会再次静默脱钩。
 *
 * 白名单：components/ui/ 与 components/business-ui/ 属组件库层（含富文本调色板等
 * 业务固有色彩），不纳入本守卫。业务代码必须走令牌。
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/** 需要受管的目录 / 文件：业务代码 */
const SCAN_ROOTS = [
  path.join(ROOT, 'client', 'src', 'pages'),
  path.join(ROOT, 'client', 'src', 'components'),
];

/** 白名单：组件库层，不纳入守卫 */
const IGNORED_PATH_SEGMENTS = [
  path.join('components', 'ui'),
  path.join('components', 'business-ui'),
];

/**
 * 上游可能覆写或需要收敛的色族。语义令牌（primary / destructive / tone-* 等）不在此列表，
 * 因此不受影响。
 */
const PALETTE_FAMILIES = [
  'blue', 'amber', 'emerald', 'rose', 'sky', 'zinc', 'red', 'green',
  'orange', 'yellow', 'indigo', 'purple', 'neutral', 'teal', 'cyan',
  'violet', 'lime', 'pink', 'gray', 'slate', 'stone', 'fuchsia',
];

const COLOR_UTILITIES = [
  'bg', 'text', 'border', 'ring', 'divide', 'outline', 'from', 'via', 'to',
  'fill', 'stroke', 'accent', 'caret', 'decoration', 'placeholder',
];

/** 带变体前缀（hover: / focus-visible: / dark: …）也要命中 */
const palettePattern = new RegExp(
  `(?<![\\w-])(?:[a-z-]+:)*(?:${COLOR_UTILITIES.join('|')})-(?:${PALETTE_FAMILIES.join('|')})-\\d{2,3}(?:\\/\\d+)?`,
  'g',
);

const errorTokenPattern = new RegExp(
  `(?<![\\w-])(?:[a-z-]+:)*(?:${COLOR_UTILITIES.join('|')})-error(?:\\/\\d+)?`,
  'g',
);

function isIgnored(filePath) {
  const relative = path.relative(ROOT, filePath);
  return IGNORED_PATH_SEGMENTS.some((segment) => relative.includes(segment));
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (isIgnored(full)) continue;
      walk(full, out);
      continue;
    }
    if (/\.(tsx?|jsx?)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function scanFile(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const findings = [];

  lines.forEach((line, index) => {
    // 注释行里的示例不拦截（令牌层的说明注释本身会引用色阶名）
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;

    for (const pattern of [palettePattern, errorTokenPattern]) {
      pattern.lastIndex = 0;
      const matches = line.match(pattern);
      if (matches) {
        for (const match of new Set(matches)) {
          findings.push({ line: index + 1, token: match });
        }
      }
    }
  });

  return findings;
}

const files = SCAN_ROOTS.flatMap((root) => walk(root));
const violations = [];

for (const file of files) {
  for (const finding of scanFile(file)) {
    violations.push({
      file: path.relative(ROOT, file).split(path.sep).join('/'),
      ...finding,
    });
  }
}

if (violations.length === 0) {
  console.log(`[design-tokens] OK：扫描 ${files.length} 个业务文件，未发现裸色阶类名或 *-error 类名。`);
  process.exit(0);
}

console.error(
  `[design-tokens] 发现 ${violations.length} 处违规。业务代码必须使用 tone-* / 语义令牌，\n` +
    `不得直接写 Tailwind 色阶类名（平台覆写了 14 个色族，规范与视觉会静默脱钩）。\n`,
);

for (const violation of violations) {
  console.error(`  ${violation.file}:${violation.line}  ${violation.token}`);
}

console.error(`\n令牌层定义位置：client/src/tailwind-theme.css（tone tokens）`);
process.exit(1);
