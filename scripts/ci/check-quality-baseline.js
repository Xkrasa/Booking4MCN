#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');

const baseline = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'quality-baseline.json'), 'utf8'),
);
const failures = [];

const assetsDir = path.join(process.cwd(), 'dist/client/assets');
if (!fs.existsSync(assetsDir)) {
  failures.push('缺少 dist/client/assets；请先运行 npm run build:prod');
} else {
  const chunks = fs
    .readdirSync(assetsDir)
    .filter((file) => file.endsWith('.js'))
    .map((file) => ({ file, bytes: fs.statSync(path.join(assetsDir, file)).size }))
    .sort((a, b) => b.bytes - a.bytes);
  if (chunks.length === 0) failures.push('生产构建没有 JavaScript chunk');
  for (const chunk of chunks) {
    console.log(`[chunk] ${chunk.file}: ${chunk.bytes} bytes`);
    if (chunk.bytes > baseline.maxChunkBytes) {
      failures.push(
        `${chunk.file} 为 ${chunk.bytes} bytes，超过 ${baseline.maxChunkBytes} bytes 基线`,
      );
    }
  }
}

for (const [configPath, allowedExclusions] of Object.entries(
  baseline.typecheckExclusions,
)) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const actual = new Set(config.exclude || []);
  const allowed = new Set(allowedExclusions);
  for (const exclusion of actual) {
    if (!allowed.has(exclusion)) {
      failures.push(`${configPath} 新增类型检查排除项：${exclusion}`);
    }
  }
  for (const exclusion of allowed) {
    if (!actual.has(exclusion)) {
      console.log(`[types] 已移除历史排除项 ${configPath}: ${exclusion}`);
    }
  }
}

if (failures.length > 0) {
  console.error(`[quality] ${failures.join('\n[quality] ')}`);
  console.error(
    '[quality] 请优先修复回归；确需调整基线时，在同一次变更中说明并审查理由。',
  );
  process.exit(1);
}
console.log('[quality] chunk 与类型检查覆盖基线通过');
