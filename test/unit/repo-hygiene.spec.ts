import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';

const repoRoot = path.resolve(__dirname, '../..');
const thisFile = 'test/unit/repo-hygiene.spec.ts';
const ignoredDirectories = new Set([
  '.git',
  '.scratch',
  'node_modules',
  'dist',
  'coverage',
  'logs',
  'test-results',
  'playwright-report',
  'uploads',
]);
const textFilePattern =
  /(?:\.(?:css|html|js|jsx|json|md|sql|ts|tsx|ya?ml|example)|^NOTICE)$/;

/** 不依赖个人 Git 状态，使发布包和干净工作树使用同一套静态检查。 */
function listRepositoryFiles(directory = repoRoot): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listRepositoryFiles(absolutePath));
    } else if (entry.isFile()) {
      files.push(
        path.relative(repoRoot, absolutePath).split(path.sep).join('/'),
      );
    }
  }
  return files;
}

function listTextFiles(): string[] {
  return listRepositoryFiles().filter(
    (file) =>
      file !== thisFile &&
      (textFilePattern.test(file) ||
        file === '.env.example' ||
        file === '.node-version'),
  );
}

function decodeRelativeTarget(rawTarget: string): string | null {
  let target = rawTarget.trim();
  if (!target || target.startsWith('#') || /^[a-z][a-z\d+.-]*:/i.test(target)) {
    return null;
  }
  const titleMatch =
    target.match(/^<([^>]+)>(?:\s+.*)?$/) ?? target.match(/^(\S+)(?:\s+.*)?$/);
  target = titleMatch?.[1] ?? target;
  target = target.split('#')[0].split('?')[0];
  if (!target) return null;
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

describe('公开仓库卫生', () => {
  it('不含已知内部组织、个人标识和废弃平台实现', () => {
    const forbidden = [
      /杭州第二分公司/,
      /线上视频号/,
      /dim_aurora_employee_with_dept_info/,
      /何平(?:0040)?/,
      /王伟(?:杰)?/,
      /C:[\\/]+Users[\\/]+WYCM/i,
      /妙搭/,
      /aiforce\.cloud/i,
      /apaas/i,
      /x-larkgw-suda-webuser/i,
      /ALLOW_GATEWAY_HEADER_AUTH/,
      /AuthNPaas/i,
      /lark-cli/i,
      /known-issues/i,
      /optimization-(?:plan|report)/i,
      /frontend-optimization-plan/i,
      /\buser_profile\b/,
      /\bfile_attachment\b/,
      /FEISHU_SYNC_ENABLED/,
      /feishuSheet\s*\.\s*syncLiveBooking/,
      /capabilities\/\*\*\/\*\.json/,
    ];
    const violations: string[] = [];

    for (const file of listTextFiles()) {
      const text = readFileSync(path.join(repoRoot, file), 'utf8');
      for (const pattern of forbidden) {
        if (pattern.test(text)) violations.push(`${file}: ${pattern}`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('公开文档不含个人机器路径、明显秘密或内部域名示例', () => {
    const forbidden = [
      /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s`]+/,
      /\/(?:home|Users)\/[A-Za-z0-9._-]+\/(?:workspace|work|code|projects?|repos?)(?:\/|\b)/i,
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
      /\bBearer\s+[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/,
      /(?:postgres(?:ql)?|mysql):\/\/[^\s/:@]+:(?!postgres@|<[^>]+>)[^\s/@]+@/i,
      /https?:\/\/[^\s/<>]*(?:\.internal|\.corp|\.lan)(?::\d+)?/i,
    ];
    const violations: string[] = [];

    for (const file of listTextFiles().filter((name) => name.endsWith('.md'))) {
      const text = readFileSync(path.join(repoRoot, file), 'utf8');
      for (const pattern of forbidden) {
        if (pattern.test(text)) violations.push(`${file}: ${pattern}`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('Markdown 相对链接与显式 docs 路径均指向入库文件', () => {
    const missing: string[] = [];
    const docsPath = /docs\/[A-Za-z0-9_./-]+\.md/g;
    const markdownLink = /!?\[[^\]]*\]\(([^)]+)\)/g;

    for (const file of listTextFiles()) {
      const text = readFileSync(path.join(repoRoot, file), 'utf8');
      const targets = new Set<string>();
      for (const match of text.matchAll(docsPath)) targets.add(match[0]);
      if (file.endsWith('.md')) {
        for (const match of text.matchAll(markdownLink)) {
          const cleanTarget = decodeRelativeTarget(match[1] ?? '');
          if (!cleanTarget) continue;
          const normalized = cleanTarget.startsWith('/')
            ? cleanTarget.slice(1)
            : path.posix.normalize(
                path.posix.join(path.posix.dirname(file), cleanTarget),
              );
          if (normalized.startsWith('../')) {
            missing.push(`${file} -> ${cleanTarget}（越出仓库）`);
            continue;
          }
          targets.add(normalized);
        }
      }

      for (const target of targets) {
        const absoluteTarget = path.join(repoRoot, target);
        if (!existsSync(absoluteTarget)) {
          missing.push(`${file} -> ${target}`);
        } else if (
          !statSync(absoluteTarget).isFile() &&
          !(target.endsWith('/') && statSync(absoluteTarget).isDirectory())
        ) {
          missing.push(`${file} -> ${target}（不是文件或目录链接）`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('公共治理入口、Issue/PR 模板和发布运维文档齐全', () => {
    const required = [
      'CONTRIBUTING.md',
      'SECURITY.md',
      'CODE_OF_CONDUCT.md',
      'SUPPORT.md',
      'MAINTAINERS.md',
      'CHANGELOG.md',
      'docs/OPERATIONS.md',
      'docs/RELEASING.md',
      '.github/ISSUE_TEMPLATE/bug_report.yml',
      '.github/ISSUE_TEMPLATE/feature_request.yml',
      '.github/ISSUE_TEMPLATE/config.yml',
      '.github/pull_request_template.md',
    ];

    expect(
      required.filter((file) => !existsSync(path.join(repoRoot, file))),
    ).toEqual([]);
  });

  it('README 保留可复现安装、迁移、HTTPS 和未验证集成边界', () => {
    const readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    const nodeVersion = readFileSync(
      path.join(repoRoot, '.node-version'),
      'utf8',
    ).trim();
    const packageVersion = JSON.parse(
      readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
    ).version as string;

    expect(readme).toContain(`Node.js \`${nodeVersion}\``);
    expect(readme).toContain(`\`${packageVersion}\``);
    for (const requiredText of [
      'npm ci --no-audit --no-fund',
      'npm run db:migrate',
      'npm run db:seed',
      'docker compose up -d --build',
      'Secure',
      '未验证',
      './docs/OPERATIONS.md',
      './docs/RELEASING.md',
      './SECURITY.md',
      './THIRD_PARTY_NOTICES.md',
    ]) {
      expect(readme).toContain(requiredText);
    }
  });
});
