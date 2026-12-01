/**
 * pre-commit 启动适配的纯函数测试。
 *
 * `scripts/` 此前没有任何测试接缝：本文件在 `toSpawnSpec` 上建立唯一接缝，覆盖
 * 「Windows 下命令与参数一视同仁地引号化」与「其余平台原样传递」两类外部可见行为。
 *
 * 为什么平台分支可测：`process.platform` 在**调用时**读取（不是模块加载时捕获），
 * 因此 stub 平台即可覆盖 Windows 分支，无需真的处在含空格的安装路径下。
 */
type SpawnSpec = { command: string; argv: string[] };

const { toSpawnSpec } = jest.requireActual<{
  toSpawnSpec: (binName: string, args: string[]) => SpawnSpec;
}>('../../scripts/spawn-spec');

const ORIGINAL_PLATFORM = process.platform;
const ORIGINAL_COMSPEC = process.env.ComSpec;

function setPlatform(platform: string): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

beforeEach(() => {
  process.env.ComSpec = 'cmd.exe';
});

afterEach(() => {
  setPlatform(ORIGINAL_PLATFORM);
  if (ORIGINAL_COMSPEC === undefined) {
    delete process.env.ComSpec;
  } else {
    process.env.ComSpec = ORIGINAL_COMSPEC;
  }
});

describe('toSpawnSpec — 跨平台启动外壳程序', () => {
  it('非 Windows 平台原样传递命令与参数，不做任何改写', () => {
    setPlatform('linux');

    const spec = toSpawnSpec('npm', ['run', 'lint']);

    expect(spec).toEqual({ command: 'npm', argv: ['run', 'lint'] });
  });

  it('Windows 下经 cmd.exe 启动，并把整条命令行交给 /c', () => {
    setPlatform('win32');

    const spec = toSpawnSpec('npm', ['run', 'lint']);

    expect(spec.command).toBe('cmd.exe');
    expect(spec.argv).toEqual(['/d', '/s', '/c', 'npm run lint']);
  });

  it('Windows 下裸命令名保持不加引号', () => {
    setPlatform('win32');

    const spec = toSpawnSpec('npm', []);

    expect(spec.argv[3]).toBe('npm');
  });

  it('Windows 下命令本身含空格时同样加引号（安装路径含空格的场景）', () => {
    setPlatform('win32');

    const spec = toSpawnSpec('C:\\Program Files\\nodejs\\npm.cmd', ['run', 'lint']);

    expect(spec.argv[3]).toBe('"C:\\Program Files\\nodejs\\npm.cmd" run lint');
  });

  it('Windows 下参数含空格时加引号', () => {
    setPlatform('win32');

    const spec = toSpawnSpec('npx', ['eslint', 'a b.ts']);

    expect(spec.argv[3]).toBe('npx eslint "a b.ts"');
  });

  it('Windows 下参数内的双引号按该 shell 约定转义为两个双引号', () => {
    setPlatform('win32');

    const spec = toSpawnSpec('npx', ['--rule', 'say "hi"']);

    expect(spec.argv[3]).toBe('npx --rule "say ""hi"""');
  });
});
