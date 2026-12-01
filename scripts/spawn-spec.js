#!/usr/bin/env node
'use strict';

/**
 * 跨平台启动 npm / npx 这类外壳程序的适配。
 *
 * 背景：Windows 上 npm/npx 只有 `npm.cmd` / `npx.cmd` 外壳，而 Node 20+（含 18.20+）
 * 出于安全修复，禁止直接 spawn `.cmd` / `.bat`——直接 spawn 会得到 ENOENT 或 EINVAL。
 * 唯一可靠的走法是经 `cmd.exe` 启动。
 *
 * 本模块把「命令 + 参数」整理成可直接交给 child_process 的 `{ command, argv }`：
 * - Windows：`cmd.exe /d /s /c "<命令行>"`，并对**命令与参数一视同仁**地加引号
 *   （命令本身也可能来自含空格的安装路径），避免 shell 重新切分参数；
 *   引号内的双引号按该 shell 的约定转义为两个双引号（反斜杠不是它的转义字符）；
 * - 其余平台：原样传递，保持 `shell: false`，同样避免 shell 重新解析参数。
 *
 * 注意：走 cmd.exe 时整条命令行是 re-parse 的，含 `%`、`&` 等 cmd 元字符的路径仍有风险；
 * 本仓库的路径不含这些字符。引号化只覆盖「空格与双引号」，不承担通用 shell 转义。
 */
function toSpawnSpec(binName, args) {
  if (process.platform !== 'win32') {
    return { command: binName, argv: args };
  }

  const quote = (value) =>
    /[\s"]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  const commandLine = [binName, ...args].map(quote).join(' ');

  return {
    command: process.env.ComSpec || 'cmd.exe',
    argv: ['/d', '/s', '/c', commandLine],
  };
}

module.exports = { toSpawnSpec };
