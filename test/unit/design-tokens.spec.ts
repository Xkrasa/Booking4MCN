/**
 * 设计令牌基线测试
 *
 * 守住三条不变量：
 *
 * 1. **令牌必须是字面值**。一旦写成 `var(--color-amber-50)`，上游主题覆写就会静默传导到本应用，令牌层形同虚设。
 * 2. **每个 tone 令牌的取值必须等于 Tailwind 原生调色板对应值**（取值口径见
 *    `docs/adr/0007-tone-tokens-are-literal-and-self-owned.md`）。
 *    AGENTS.md 的规范是按 Tailwind 标准值写的，回到原生值即「规范与实现重新对齐」。
 *    交叉校验对象是 node_modules/tailwindcss/theme.css，因此不需要手工维护色值常量，
 *    也不会因手工换算写错而失真。
 * 3. **双向完备**：CSS 里的每个 tone 令牌都要有映射，映射里的每个家族都要有令牌。
 *    新增令牌而不登记映射会直接失败，避免令牌层悄悄长出无人校验的条目。
 *
 * 背景：平台在 lib/tailwind-theme.css 覆写了 14 个色族（blue / amber / green / red /
 * indigo / purple / orange / yellow / neutral / pink / lime / teal / cyan / violet），
 * 且因 lib/theme-layer.css 声明的层序 `@layer theme, base, ...` 中 base 晚于 theme，
 * 覆写生效。所以「照 AGENTS.md 写 bg-amber-50」实际渲染为 #ffffdb 亮柠檬黄。
 * 本测试与 scripts/check-design-tokens.js 一起把这条链路切断。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = join(__dirname, '..', '..');
const THEME_PATH = join(ROOT, 'client', 'src', 'tailwind-theme.css');
const TAILWIND_THEME_PATH = join(ROOT, 'node_modules', 'tailwindcss', 'theme.css');

/**
 * tone 家族 → Tailwind 调色板色族（阶梯同名对应）。
 * `tone-<family>-<step>` 必须等于 Tailwind 的 `<palette>-<step>`。
 */
const TONE_TO_PALETTE: Record<string, string> = {
  confirmed: 'blue',
  attention: 'amber',
  ok: 'emerald',
  breach: 'rose',
  danger: 'red',
  neutral: 'zinc',
  'type-trial': 'indigo',
  'type-video': 'purple',
  'type-online': 'teal',
  external: 'blue',
  group: 'sky',
  current: 'rose',
};

/** 无阶梯的等值令牌：tone 名 → Tailwind 调色板名（含阶梯） */
const TONE_TO_PALETTE_EXACT: Record<string, string> = {
  'metric-revenue': 'emerald-600',
  'metric-duration': 'sky-600',
};

const themeCss = readFileSync(THEME_PATH, 'utf8');
const tailwindThemeCss = readFileSync(TAILWIND_THEME_PATH, 'utf8');

function collectStepped(css: string, prefix: string) {
  const re = new RegExp(`${prefix}-([a-z]+(?:-[a-z]+)*?)-(\\d{2,3})\\s*:\\s*([^;]+);`, 'g');
  const out = new Map<string, string>();
  for (const m of css.matchAll(re)) {
    out.set(`${m[1]}-${m[2]}`, m[3].trim());
  }
  return out;
}

const toneTokens = collectStepped(themeCss, '--color-tone');
const paletteTokens = collectStepped(tailwindThemeCss, '--color');

/** 取无阶梯的 tone 令牌：--color-tone-metric-revenue */
function collectExact(css: string) {
  const re = /--color-tone-((?:metric|current|[a-z]+)-[a-z]+)\s*:\s*([^;]+);/g;
  const out = new Map<string, string>();
  for (const m of css.matchAll(re)) {
    out.set(m[1], m[2].trim());
  }
  return out;
}

const isLiteralColor = (value: string) =>
  /^oklch\(.+\)$/.test(value) || /^#[0-9a-f]{6}$/i.test(value) || /^hsla?\(.+\)$/.test(value);

describe('色调令牌层：结构', () => {
  it('每个已登记的 tone 家族都至少定义了一个阶梯', () => {
    for (const family of Object.keys(TONE_TO_PALETTE)) {
      const steps = [...toneTokens.keys()].filter((k) => k.startsWith(`${family}-`));
      expect({ family, count: steps.length }).toEqual({ family, count: expect.any(Number) });
      expect(steps.length).toBeGreaterThan(0);
    }
  });

  it('全部阶梯令牌取值为字面颜色，不得引用上游色阶变量', () => {
    const offenders = [...toneTokens.entries()]
      .filter(([, value]) => !isLiteralColor(value))
      .map(([key, value]) => `${key} = ${value}`);

    expect(offenders).toEqual([]);
  });

  it('无阶梯令牌同样为字面颜色', () => {
    const offenders = [...collectExact(themeCss).entries()]
      .filter(([, value]) => !isLiteralColor(value))
      .map(([key, value]) => `${key} = ${value}`);

    expect(offenders).toEqual([]);
  });

  it('双向完备：CSS 里的 tone 令牌都有映射，映射都有令牌', () => {
    const mappedFamilies = new Set([
      ...Object.keys(TONE_TO_PALETTE),
      ...Object.keys(TONE_TO_PALETTE_EXACT),
    ]);
    const tokenFamilies = new Set(
      [...toneTokens.keys(), ...collectExact(themeCss).keys()].map((key) =>
        key.startsWith('metric-') || key.startsWith('type-')
          ? key.split('-').slice(0, 2).join('-')
          : key.split('-')[0],
      ),
    );

    const unmapped = [...tokenFamilies].filter((f) => !mappedFamilies.has(f));
    const missing = [...mappedFamilies].filter((f) => !tokenFamilies.has(f));

    expect({ unmapped, missing }).toEqual({ unmapped: [], missing: [] });
  });
});

describe('色调令牌层：等于 Tailwind 原生值（ADR-0007）', () => {
  it('阶梯令牌逐条等于 Tailwind 对应调色板值', () => {
    const mismatches: string[] = [];

    for (const [key, value] of toneTokens.entries()) {
      const family = [...Object.keys(TONE_TO_PALETTE)]
        .sort((a, b) => b.length - a.length)
        .find((f) => key.startsWith(`${f}-`));
      if (!family) continue;

      const step = key.slice(family.length + 1);
      const palette = TONE_TO_PALETTE[family];
      const expected = paletteTokens.get(`${palette}-${step}`);

      if (expected === undefined) {
        mismatches.push(`${key}: Tailwind 调色板缺少 ${palette}-${step}`);
        continue;
      }
      const normalizeColor = (c: string) => c.replace(/\b0\s+none\)/g, '0 0)');
      if (normalizeColor(expected) !== normalizeColor(value)) {
        mismatches.push(`${key}: ${value} != Tailwind ${palette}-${step} ${expected}`);
      }
    }

    expect(mismatches).toEqual([]);
  });

  it('无阶梯令牌等于 Tailwind 指定调色板值', () => {
    const exact = collectExact(themeCss);
    const mismatches: string[] = [];

    for (const [key, palette] of Object.entries(TONE_TO_PALETTE_EXACT)) {
      const value = exact.get(key);
      const expected = paletteTokens.get(palette);

      if (value === undefined) {
        mismatches.push(`缺少令牌 --color-tone-${key}`);
        continue;
      }
      if (expected === undefined) {
        mismatches.push(`Tailwind 调色板缺少 ${palette}`);
        continue;
      }
      if (expected !== value) {
        mismatches.push(`tone-${key}: ${value} != Tailwind ${palette} ${expected}`);
      }
    }

    expect(mismatches).toEqual([]);
  });
});

describe('按钮与卡片边框语义令牌映射', () => {
  it('@theme inline 映射按钮与卡片边框变量且不残留旧蓝色基色', () => {
    expect(themeCss).toMatch(/--color-primary-border\s*:\s*var\(--primary-border\)/);
    expect(themeCss).toMatch(/--color-secondary-border\s*:\s*var\(--secondary-border\)/);
    expect(themeCss).toMatch(/--color-destructive-border\s*:\s*var\(--destructive-border\)/);
    expect(themeCss).toMatch(/--color-card-border\s*:\s*var\(--card-border\)/);
    expect(themeCss).toMatch(/--card-border\s*:/);
    expect(themeCss).not.toContain('205 99%');
  });
});

describe('裸色阶守卫：业务代码不得引入裸色阶类名', () => {
  it('check:design-tokens 脚本零违规通过', () => {
    const scriptPath = join(ROOT, 'scripts', 'check-design-tokens.js');
    const res = spawnSync('node', [scriptPath], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });

    expect(res.status).toBe(0);
  });
});
