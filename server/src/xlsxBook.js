/**
 * Книга Excel со свободными листами: заголовки, несколько таблиц на листе, формулы, фильтр (отчёт инвесторов,
 * investorBook.js). Простые листы «одна таблица — один лист» пишет xlsxWrite.js.
 *
 * Лист: { name, widths, grid, freeze, filter }. grid — строки ячеек: { v, f, s } — значение, формула (по-английски,
 * без «=») и вид из CELL_STYLES. Формулу пишем вместе с готовым значением: файл сразу читается в телефоне и в
 * просмотре, где формулы не считают. filter — { row, cols, last }: строка шапки (с 1), число колонок, последняя строка.
 */
import { zipBuffer } from './zip.js';
import { excelDate } from './xlsxWrite.js';

const MONEY = '#,##0;[Red]\\-#,##0;0';
/** Виды ячеек: шрифт, заливка, формат числа. Те же имена понимает Google-таблица (investorBook.js) */
export const CELL_STYLES = {
  text: {}, title: { bold: true, size: 14 }, sub: { bold: true, size: 12 }, note: { color: '6B7280' },
  head: { bold: true, fill: 'E9EEF5', wrap: true }, headNum: { bold: true, fill: 'E9EEF5', wrap: true, align: 'right' }, headText: { bold: true, fill: 'E9EEF5', align: 'left', indent: 1 }, wrap: { wrap: true }, desc: { align: 'left', indent: 1 },
  money: { fmt: MONEY }, total: { bold: true, fill: 'F3F4F6' }, totalMoney: { bold: true, fill: 'F3F4F6', fmt: MONEY },
  pct: { fmt: '0%' }, day: { fmt: 'dd.mm.yyyy', align: 'left' }, month: { fmt: 'mm.yyyy', align: 'left' }, year: { fmt: '0', align: 'left' },
  headMonth: { bold: true, fill: 'E9EEF5', fmt: 'mm.yyyy', align: 'right' }, mark: { color: 'B45309' }
};
const NAMES = Object.keys(CELL_STYLES);
const FMTS = [...new Set(NAMES.map((k) => CELL_STYLES[k].fmt).filter(Boolean))];
const FMT_BASE = 170;
const MAX_TEXT = 32000;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // Знаки, которых в XML быть не может: управляющие и половинки смайлов
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').toWellFormed();

/** Буква колонки: 0 → A, 26 → AA */
export const col = (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
/** Имя листа: без запрещённых знаков, до 31 */
export const tabTitle = (s) => String(s).replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').slice(0, 31).trim() || 'Лист';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

function stylesXml() {
  const fonts = NAMES.map((k) => {
    const x = CELL_STYLES[k];
    return `<font>${x.bold ? '<b/>' : ''}<sz val="${x.size || 10}"/>${x.color ? `<color rgb="FF${x.color}"/>` : ''}<name val="Arial"/></font>`;
  }).join('');
  // Первые две заливки Excel занимает сам
  const fills = NAMES.map((k) => (CELL_STYLES[k].fill
    ? `<fill><patternFill patternType="solid"><fgColor rgb="FF${CELL_STYLES[k].fill}"/><bgColor indexed="64"/></patternFill></fill>` : '<fill><patternFill patternType="none"/></fill>')).join('');
  const xfs = NAMES.map((k, i) => {
    const x = CELL_STYLES[k];
    return `<xf numFmtId="${x.fmt ? FMT_BASE + FMTS.indexOf(x.fmt) : 0}" fontId="${i}" fillId="${x.fill ? 2 + i : 0}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"${x.wrap ? ' wrapText="1"' : ''}${x.align ? ` horizontal="${x.align}"` : ''}${x.indent ? ` indent="${x.indent}"` : ''}/></xf>`;
  }).join('');
  return `${HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="${FMTS.length}">${FMTS.map((f, i) => `<numFmt numFmtId="${FMT_BASE + i}" formatCode="${esc(f)}"/>`).join('')}</numFmts><fonts count="${NAMES.length}">${fonts}</fonts><fills count="${NAMES.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${NAMES.length}">${xfs}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

/** Значение ячейки: дата — числом Excel, остальное как есть */
export const cellValue = (c) => (['day', 'month', 'headMonth'].includes(c.s) ? excelDate(c.v) : c.v);

/** Книга → Promise<Buffer> */
export function writeBook(sheets, now = Date.now()) {
  const strings = new Map();
  let used = 0;
  const str = (s) => {
    used++;
    const v = String(s).slice(0, MAX_TEXT);
    if (!strings.has(v)) strings.set(v, strings.size);
    return strings.get(v);
  };
  const cell = (ref, raw) => {
    if (raw === null || raw === undefined || raw === '') return '';
    const c = typeof raw === 'object' ? raw : { v: raw };
    const s = Math.max(0, NAMES.indexOf(c.s || 'text'));
    const f = c.f ? `<f>${esc(c.f)}</f>` : '';
    const v = cellValue(c);
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${s}">${f}<v>${v}</v></c>`;
    if (v === null || v === undefined || v === '') return `<c r="${ref}" s="${s}">${f}</c>`;
    return `<c r="${ref}" s="${s}" t="s"><v>${str(v)}</v></c>`;
  };
  const list = sheets.map((s, i) => ({ name: esc(tabTitle(s.name)), id: i + 1 }));
  const area = (f) => `A${f.row}:${col(f.cols - 1)}${f.last}`;
  const pages = sheets.map((sheet, n) => {
    const rows = sheet.grid.map((r, i) => `<row r="${i + 1}">${(r || []).map((c, k) => cell(`${col(k)}${i + 1}`, c)).join('')}</row>`).join('');
    const freeze = sheet.freeze ? `<pane ySplit="${sheet.freeze}" topLeftCell="A${sheet.freeze + 1}" activePane="bottomLeft" state="frozen"/>` : '';
    return { name: `xl/worksheets/sheet${n + 1}.xml`, data: `${HEAD}<worksheet xmlns="${MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0"${n ? '' : ' tabSelected="1"'} workbookViewId="0">${freeze}</sheetView></sheetViews><cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData>${sheet.filter ? `<autoFilter ref="${area(sheet.filter)}"/>` : ''}<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>` };
  });
  const names = sheets.map((s, i) => (s.filter
    ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${list[i].name.replace(/'/g, "''")}'!$A$${s.filter.row}:$${col(s.filter.cols - 1)}$${s.filter.last}</definedName>` : '')).join('');
  const files = [
    { name: '[Content_Types].xml', data: `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/>${list.map((s) => `<Override PartName="/xl/worksheets/sheet${s.id}.xml" ContentType="${TYPE}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${TYPE}.sharedStrings+xml"/></Types>` },
    { name: '_rels/.rels', data: `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${list.map((s) => `<sheet name="${s.name}" sheetId="${s.id}" r:id="rId${s.id}"/>`).join('')}</sheets>${names ? `<definedNames>${names}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${HEAD}<Relationships xmlns="${PKG}/relationships">${list.map((s) => `<Relationship Id="rId${s.id}" Type="${REL}/worksheet" Target="worksheets/sheet${s.id}.xml"/>`).join('')}<Relationship Id="rId${list.length + 1}" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId${list.length + 2}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: stylesXml() },
    ...pages,
    { name: 'xl/sharedStrings.xml', data: `${HEAD}<sst xmlns="${MAIN}" count="${used}" uniqueCount="${strings.size}">${[...strings.keys()].map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>` }
  ];
  return zipBuffer(files.map((f) => ({ ...f, data: Buffer.from(f.data, 'utf8') })), now);
}
