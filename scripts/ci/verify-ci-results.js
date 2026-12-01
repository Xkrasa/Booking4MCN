#!/usr/bin/env node

const fs = require('node:fs');

const kind = process.argv[2];
const file = process.argv[3];
if (!['jest', 'playwright'].includes(kind) || !file) {
  console.error('用法：node scripts/ci/verify-ci-results.js <jest|playwright> <结果 JSON>');
  process.exit(2);
}
if (!fs.existsSync(file)) {
  console.error(`[ci-results] 缺少 ${file}；测试未完成或没有写出结果`);
  process.exit(1);
}

let report;
try {
  report = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (error) {
  console.error(`[ci-results] 无法解析 ${file}: ${error.message}`);
  process.exit(1);
}
let passed;
let total;
if (kind === 'jest') {
  ({ numPassedTests: passed, numTotalTests: total } = report);
} else {
  const specs = [];
  function visit(suite) {
    for (const spec of suite.specs || []) specs.push(spec);
    for (const child of suite.suites || []) visit(child);
  }
  for (const suite of report.suites || []) visit(suite);
  total = specs.length;
  passed = specs.filter(
    (spec) => spec.ok && spec.tests.every((test) => test.status === 'expected'),
  ).length;
}
if (!Number.isInteger(total) || !Number.isInteger(passed) || passed < 1 || passed !== total) {
  console.error(
    `[ci-results] 非可信结果：${kind} passed=${passed}, total=${total}；跳过/未完成也会阻断`,
  );
  process.exit(1);
}
console.log(`[ci-results] ${kind}: ${passed}/${total} 项实际通过`);
