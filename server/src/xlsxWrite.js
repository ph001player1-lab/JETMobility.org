/**
 * Запись файла Excel (.xlsx) без сторонних библиотек: листы с закреплённой жирной шапкой, фильтром и шириной
 * колонок. Файл — zip с XML (zip.js). Чтение — xlsx.js.
 */
import { zipBuffer } from './zip.js';

/** Стили ячеек (номер = место в <cellXfs>) */
const STYLE = { text: 0, head: 1, money: 2, day: 3, time: 4, warn: 5, id: 6 };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // Знаки, которых в XML быть не может (бывают в именах из мессенджеров): управляющие и половинки смайлов
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').toWellFormed();
const MAX_TEXT = 32000;

/** Дата Excel — число дней; время — по Пхукету. '2026-12-27' — день, ISO со временем — день и время */
export function excelDate(value) {
  if (!value) return null;
  const s = String(value);
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : Date.parse(s) + 7 * 3600000;
  return Number.isFinite(ms) ? Math.round((ms / 86400000 + 25569) * 86400) / 86400 : null;
}

const col = (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));

/** sheets: [{ name, cols: [{ title, width, type }], rows: [[значение, …], …] }]; type: text, money, day, time, warn, id → Promise<Buffer> */
export function writeXlsx(sheets, now = Date.now()) {
  const strings = new Map();
  let used = 0;
  const str = (s) => {
    used++;
    const v = String(s).slice(0, MAX_TEXT);
    if (!strings.has(v)) strings.set(v, strings.size);
    return strings.get(v);
  };
  const cell = (ref, value, type) => {
    if (value === null || value === undefined || value === '') return '';
    if (type === 'day' || type === 'time') {
      const n = excelDate(type === 'day' ? String(value).slice(0, 10) : value);
      return n === null ? '' : `<c r="${ref}" s="${STYLE[type]}"><v>${n}</v></c>`;
    }
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}" s="${STYLE[type] ?? 0}"><v>${value}</v></c>`;
    return `<c r="${ref}" s="${type === 'head' ? 1 : 0}" t="s"><v>${str(value)}</v></c>`;
  };
  const files = sheets.map((sheet, n) => {
    const last = col(sheet.cols.length - 1);
    const rows = [sheet.cols.map((c) => c.title), ...sheet.rows];
    const xml = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, k) => cell(`${col(k)}${i + 1}`, v, i ? sheet.cols[k]?.type || 'text' : 'head')).join('')}</row>`).join('');
    return { name: `xl/worksheets/sheet${n + 1}.xml`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView${n ? '' : ' tabSelected="1"'} workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${sheet.cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width || 14}" customWidth="1"/>`).join('')}</cols><sheetData>${xml}</sheetData><autoFilter ref="A1:${last}${rows.length}"/></worksheet>` };
  });
  const list = sheets.map((s, i) => ({ name: esc(s.name.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31)), id: i + 1 }));
  files.unshift(
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${list.map((s) => `<Override PartName="/xl/worksheets/sheet${s.id}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${list.map((s) => `<sheet name="${s.name}" sheetId="${s.id}" r:id="rId${s.id}"/>`).join('')}</sheets><definedNames>${sheets.map((s, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${list[i].name.replace(/'/g, "''")}'!$A$1:$${col(s.cols.length - 1)}$${s.rows.length + 1}</definedName>`).join('')}</definedNames></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((s) => `<Relationship Id="rId${s.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${s.id}.xml"/>`).join('')}<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${list.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy"/><numFmt numFmtId="165" formatCode="dd\\.mm\\.yyyy\\ hh:mm"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFC0392B"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE9EEF5"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf><xf numFmtId="3" fontId="2" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" indent="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    { name: 'xl/sharedStrings.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${used}" uniqueCount="${strings.size}">${[...strings.keys()].map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>` }
  );
  return zipBuffer(files.map((f) => ({ ...f, data: Buffer.from(f.data, 'utf8') })), now);
}
