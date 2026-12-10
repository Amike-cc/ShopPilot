/**
 * 表格行清洗脚本（注入页面执行；与单测共用同一份源码）。
 *
 * 已把原 `constants/invoice.ts` 中的实现搬到中立的 table-read 模块：
 * 经营数据采集与通用任务步骤都要用，不再依赖已下线的发票模块。
 *
 * 为什么要清洗：
 * - 表头行会被重复读进 tbody（合并表头的第二行尤其常见）；
 * - 空表会返回「暂无数据」这种占位行，不能当成一条真实记录；
 * - 合并表头表的第二行是子列名，只拿第一行当词表时会被误判成数据。
 * 写成字符串常量是为了能注入页面脚本，同时也让单测对着同一份实现验证。
 */
export const TABLE_ROW_CLEAN_FN = `
  const __cleanRows = (out, theadLabels) => {
    const EMPTY_WORDS = /^(暂无数据|暂无信息|暂无记录|暂无|没有数据|无数据|no ?data|-|—|--)$/i;
    if (!Array.isArray(out) || !out.length) return [];
    const given = Array.isArray(theadLabels) ? theadLabels : [];
    const source = given.length ? given : (Array.isArray(out[0]) ? out[0] : []);
    const headerLabels = new Set(source.map(x => String(x).trim()).filter(Boolean));
    const looksLikeHeader = (vals) =>
      headerLabels.size > 0 && vals.length > 0 &&
      vals.filter(v => headerLabels.has(v)).length / vals.length >= 0.6;
    return out.filter((row, idx) => {
      if (!Array.isArray(row)) return false;
      const vals = row.map(x => String(x).trim()).filter(Boolean);
      if (!vals.length) return false;
      if (vals.every(v => EMPTY_WORDS.test(v))) return false;
      if (idx > 0 && looksLikeHeader(vals)) return false;
      return true;
    });
  };
`
