/**
 * 穷举检查惯用法：放在 switch 的 default 分支，所有联合成员被 case 覆盖后
 * 参数类型收窄为 never；联合新增成员时此处编译期报错（防漂移，见
 * shared/cancellation-policy.ts 的三域取消决策映射）。
 */
export function assertNever(value: never): never {
  throw new Error(`unreachable value: ${JSON.stringify(value)}`);
}
