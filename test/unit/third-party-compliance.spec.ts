import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import * as path from 'node:path';

const repoRoot = path.resolve(__dirname, '../..');

function listRepositoryFiles(): string[] {
  return execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard'],
    { cwd: repoRoot, encoding: 'utf8' },
  )
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((file) => existsSync(path.join(repoRoot, file)));
}

function hasStandaloneFontSignature(file: string): boolean {
  const descriptor = openSync(path.join(repoRoot, file), 'r');
  try {
    const signature = Buffer.alloc(4);
    const bytesRead = readSync(descriptor, signature, 0, 4, 0);
    const hex = signature.subarray(0, bytesRead).toString('hex');
    return [
      '774f4646', // WOFF
      '774f4632', // WOFF2
      '00010000', // TrueType
      '4f54544f', // OpenType/CFF
      '74727565', // legacy TrueType
      '74797031', // legacy Type 1
    ].includes(hex);
  } finally {
    closeSync(descriptor);
  }
}

describe('第三方素材合规', () => {
  it('当前树不存在或加载 MiSans 字体副本', () => {
    const repositoryFiles = listRepositoryFiles();
    const textFiles = repositoryFiles.filter(
      (file) =>
        (file.startsWith('client/') ||
          ['vite.config.ts', 'tailwind.config.ts'].includes(file)) &&
        /\.(?:css|html|js|jsx|ts|tsx|svg)$/.test(file),
    );
    const referencingFiles = textFiles.filter((file) =>
      /misans/i.test(readFileSync(path.join(repoRoot, file), 'utf8')),
    );

    expect(repositoryFiles.filter((file) => /misans/i.test(file))).toEqual([]);
    expect(referencingFiles).toEqual([]);
  });

  it('拒绝未经登记直接入库的独立字体二进制（包括改扩展名）', () => {
    const fontFiles = listRepositoryFiles().filter(
      (file) =>
        /\.(?:eot|ttf|otf|woff2?)$/i.test(file) ||
        hasStandaloneFontSignature(file),
    );

    // 当前没有独立字体文件。未来引入许可明确的字体时，应先把文件与许可登记进
    // THIRD_PARTY_NOTICES.md，再将此处改为逐文件核对声明的显式清单。
    expect(fontFiles).toEqual([]);
  });

  it('为复制型 shadcn/ui 组件保留来源与完整 MIT 许可', () => {
    const notice = readFileSync(
      path.join(repoRoot, 'THIRD_PARTY_NOTICES.md'),
      'utf8',
    );
    const license = readFileSync(
      path.join(repoRoot, 'licenses/shadcn-ui-MIT.txt'),
      'utf8',
    );

    expect(notice).toContain('https://github.com/shadcn-ui/ui');
    expect(notice).toContain('client/src/components/ui');
    expect(notice).toContain('本地修改');
    expect(license.trim()).toBe(`MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`);
  });

  it('从许可入口可发现第三方声明和历史字体处置待办', () => {
    const readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    const notice = readFileSync(path.join(repoRoot, 'NOTICE'), 'utf8');
    const changelog = readFileSync(path.join(repoRoot, 'CHANGELOG.md'), 'utf8');

    expect(readme).toContain('./THIRD_PARTY_NOTICES.md');
    expect(notice).toContain('THIRD_PARTY_NOTICES.md');
    expect(changelog).toContain('MiSans');
    expect(changelog).toContain('历史');
    expect(changelog).toContain('维护者');
  });

  it('登记文档内嵌的 JetBrains Mono 并保留其 OFL 声明', () => {
    const notice = readFileSync(
      path.join(repoRoot, 'THIRD_PARTY_NOTICES.md'),
      'utf8',
    );
    const documentPaths = ['docs/architecture.html', 'docs/booking-flow.html'];

    expect(notice).toContain('https://github.com/JetBrains/JetBrainsMono');
    for (const documentPath of documentPaths) {
      expect(notice).toContain(documentPath);
      const document = readFileSync(path.join(repoRoot, documentPath), 'utf8');
      expect(document).toContain(
        'Copyright 2020 The JetBrains Mono Project Authors',
      );
      expect(document).toContain(
        'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007',
      );
      expect(document).toContain('PERMISSION & CONDITIONS');
      expect(document).toContain('DISCLAIMER');
    }
  });

  it('为直接入库图标使用的 Lucide 图形保留完整许可', () => {
    const notice = readFileSync(
      path.join(repoRoot, 'THIRD_PARTY_NOTICES.md'),
      'utf8',
    );
    const license = readFileSync(
      path.join(repoRoot, 'licenses/lucide-ISC-and-MIT.txt'),
      'utf8',
    );

    expect(notice).toContain('https://github.com/lucide-icons/lucide');
    expect(notice).toContain('client/src/components/ui/icons');
    expect(notice).toContain(
      'client/src/components/business-ui/user-profile/error-image.tsx',
    );
    expect(notice).toContain(
      'client/src/components/business-ui/department-select/icon-department.tsx',
    );
    expect(license).toContain('ISC License');
    expect(license).toContain('Copyright (c) 2013-2023 Cole Bemis');
    expect(license).toContain(
      'copyright notice and this permission notice appear in all copies',
    );
    expect(license).toContain('The MIT License (MIT)');
  });
});
