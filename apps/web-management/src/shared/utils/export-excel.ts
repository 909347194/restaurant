/**
 * Excel 导出：基于 SheetJS，把多张表（sheet）写成一个 .xlsx 并触发浏览器下载。
 * 表头用中文、列宽按内容自适应；数字保持数值类型，便于财务二次计算。
 * SheetJS 只在用户点导出时动态 import，不进首屏 chunk。
 */

export interface ExcelSheet {
  /** sheet 名（Excel 限 31 字符） */
  name: string
  /** 中文表头顺序 */
  headers: string[]
  /** 数据行：key 与 headers 一一对应的对象数组 */
  rows: Array<Record<string, string | number | null>>
}

export async function exportExcel(filename: string, sheets: ExcelSheet[]): Promise<void> {
  const XLSX = await import('xlsx')
  const book = XLSX.utils.book_new()
  for (const sheet of sheets) {
    // 按 headers 顺序组织成二维数组，缺失值留空
    const aoa: Array<Array<string | number>> = [
      sheet.headers,
      ...sheet.rows.map((row) => sheet.headers.map((h) => row[h] ?? '')),
    ]
    const ws = XLSX.utils.aoa_to_sheet(aoa)

    // 简单列宽：表头与内容取最大长度，中文按 2 字符宽估算，上限 40
    ws['!cols'] = sheet.headers.map((h) => {
      let max = strWidth(h)
      for (const row of sheet.rows) max = Math.max(max, strWidth(String(row[h] ?? '')))
      return { wch: Math.min(Math.max(max + 2, 10), 40) }
    })

    XLSX.utils.book_append_sheet(book, ws, sheet.name.slice(0, 31))
  }
  XLSX.writeFile(book, filename)
}

function strWidth(s: string): number {
  let w = 0
  for (const ch of s) w += /[\u4e00-\u9fa5]/.test(ch) ? 2 : 1
  return w
}
