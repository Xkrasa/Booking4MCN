/**
 * 把 Drizzle 条件对象摊平成可断言的文本（列名 + 参数值）。
 *
 * 为什么需要：替身返回的行是固定值，证明不了 **SQL 条件里到底有没有某个分支**
 * （例如「昵称兜底」是否还在），只能直接看条件本身。
 *
 * 为什么不能 `JSON.stringify`：`Column.table` 回指 `PgTable`，而表又持有列，
 * 是循环引用（`Converting circular structure to JSON`）。
 */
export function sqlTextOf(node: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  const walk = (value: unknown) => {
    if (value == null) return;
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    const record = value as Record<string, unknown>;
    // Column：列名是断言对象；不要顺着 table 走（会绕回整张表）
    if (typeof record.name === 'string' && record.table) {
      parts.push(record.name);
      return;
    }
    // Param 的值 + SQL 的 queryChunks（StringChunk.value 是 string[]，由上面的数组分支处理）
    if (record.value !== undefined) walk(record.value);
    if (Array.isArray(record.queryChunks)) record.queryChunks.forEach(walk);
  };
  walk(node);
  return parts.join(' | ');
}
