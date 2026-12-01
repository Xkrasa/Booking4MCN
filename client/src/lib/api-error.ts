/**
 * 从 axios 错误里取出服务端的领域文案，取不到就用调用方的兜底文案。
 *
 * 取值顺序（四档，先命中先返回）：
 *   1. `response.data.error.message` —— 审批域的嵌套形态；
 *   2. `response.data.message` —— 本仓主流形态；
 *   3. `error.message` —— **无响应体时**（网络错误、请求未发出等）唯一的线索。
 *      这一档不可省：省掉后这类错误只能显示通用兜底，等于丢掉排障信息；
 *   4. 调用方兜底。
 *
 * 这是本仓**唯一**的错误文案提取实现。此前存在四个同形状副本（本模块、调试组件目录下的
 * 局部模块、妆造域两个组件内的局部函数），2026-09-19 收敛至此。**不要再新增副本**——
 * 需要别的取值顺序就改这里，不要在各页面里再抄一份。
 *
 * 调用方逐个传入自己的兜底文案，本函数不改写兜底文案。
 */
export function extractApiErrorMessage(error: unknown, fallback: string): string {
  const err = error as {
    response?: { data?: { message?: string; error?: { message?: string } } };
    message?: string;
  };
  return (
    err?.response?.data?.error?.message ??
    err?.response?.data?.message ??
    err?.message ??
    fallback
  );
}
