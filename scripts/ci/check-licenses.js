#!/usr/bin/env node

const fs = require('node:fs');

const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
const allowed = new Set([
  '0BSD',
  'Apache-2.0',
  'Apache-2.0 AND LGPL-3.0-or-later',
  'Apache-2.0 AND LGPL-3.0-or-later AND MIT',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'LGPL-3.0-or-later',
  'MIT',
  'Unlicense',
]);

// lockfile v3 偶尔遗漏老包的 licenses 字段；只允许锁定版本的已核对声明。
const reviewedLegacyLicenses = new Map([
  ['node_modules/busboy', { version: '1.6.0', license: 'MIT' }],
  ['node_modules/streamsearch', { version: '1.1.0', license: 'MIT' }],
]);

const failures = [];
let productionPackages = 0;
for (const [path, pkg] of Object.entries(lock.packages)) {
  if (!path.startsWith('node_modules/') || pkg.dev) continue;
  productionPackages += 1;
  const reviewed = reviewedLegacyLicenses.get(path);
  const license =
    pkg.license || (reviewed?.version === pkg.version ? reviewed.license : undefined);
  if (!license) {
    failures.push(`${path}@${pkg.version}: 缺少许可声明`);
  } else if (!allowed.has(license)) {
    failures.push(`${path}@${pkg.version}: 未批准的生产依赖许可 ${license}`);
  }
}

if (productionPackages === 0) failures.push('锁文件中没有生产依赖，拒绝空检查通过');
if (failures.length > 0) {
  console.error(`[licenses] ${failures.join('\n[licenses] ')}`);
  console.error('[licenses] 请核对上游许可；确认兼容后更新明确白名单，不要忽略未知许可。');
  process.exit(1);
}
console.log(`[licenses] ${productionPackages} 个生产依赖的许可均通过`);
