/**
 * Книга Excel со свободными листами: заголовки, несколько таблиц на листе, формулы, фильтр (отчёт инвесторов,
 * investorBook.js). Простые листы «одна таблица — один лист» пишет xlsxWrite.js.
 *
 * Лист: { name, widths, grid, freeze, filter }. grid — строки ячеек: { v, f, s } — значение, формула (по-английски,
 * без «=») и вид из CELL_STYLES. Формулу пишем вместе с готовым значением: файл сразу читается в телефоне и в
 * просмотре, где формулы не считают. note у ячейки — примечание (видно при наведении), to: { sheet, ref } — переход по
 * нажатию на строки другого листа. filter — { row, cols, last }: строка шапки (с 1), число колонок, последняя строка.
 */
import { zipBuffer } from './zip.js';
import { excelDate } from './xlsxWrite.js';

const MONEY = '#,##0;[Red]\\-#,##0;0';
const LINK = '1D4ED8';
/** Виды ячеек: шрифт, заливка, формат числа. Те же имена понимает Google-таблица (investorBook.js) */
export const CELL_STYLES = {
  text: {}, title: { bold: true, size: 14 }, sub: { bold: true, size: 12 }, note: { color: '6B7280' }, hint: { color: '6B7280', align: 'left', indent: 1 },
  head: { bold: true, fill: 'E9EEF5', wrap: true }, headNum: { bold: true, fill: 'E9EEF5', wrap: true, align: 'right' }, headText: { bold: true, fill: 'E9EEF5', align: 'left', indent: 1 }, wrap: { wrap: true }, desc: { align: 'left', indent: 1 }, why: { align: 'left', indent: 1, wrap: true },
  money: { fmt: MONEY }, total: { bold: true, fill: 'F3F4F6' }, totalMoney: { bold: true, fill: 'F3F4F6', fmt: MONEY },
  pct: { fmt: '0%' }, day: { fmt: 'dd.mm.yyyy', align: 'left' }, month: { fmt: 'mm.yyyy', align: 'left' }, year: { fmt: '0', align: 'left' },
  headMonth: { bold: true, fill: 'E9EEF5', fmt: 'mm.yyyy', align: 'right' }, mark: { color: 'B45309' },
  // То же, но на ячейку можно нажать
  textLink: { color: LINK }, moneyLink: { fmt: MONEY, color: LINK }, totalMoneyLink: { bold: true, fill: 'F3F4F6', fmt: MONEY, color: LINK }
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

/* Примечания: текст — в comments, рамка — в старом формате VML: без неё Excel примечание не покажет */
const NOTE_WIDTH = 380;
const colPx = (w) => Math.round(w * 7 + 5);
/** Сколько строк займёт текст в рамке: длинная строка переносится */
const noteLines = (s) => String(s).split('\n').reduce((n, x) => n + Math.max(1, Math.ceil(x.length / 62)), 0);

function notesXml(notes) {
  return `${HEAD}<comments xmlns="${MAIN}"><authors><author>Jet Mobility</author></authors><commentList>${notes.map((x) => `<comment ref="${x.ref}" authorId="0"><text><r><rPr><sz val="9"/><color indexed="81"/><rFont val="Arial"/></rPr><t xml:space="preserve">${esc(String(x.note).slice(0, MAX_TEXT))}</t></r></text></comment>`).join('')}</commentList></comments>`;
}

/** Рамки примечаний листа; block — номер первой тысячи номеров фигур: у каждого листа свои */
function framesXml(notes, widths, block) {
  const px = (c) => colPx(widths[c] ?? 9);
  const shapes = notes.map((x, i) => {
    const left = x.col + 1;
    let right = left;
    let rest = NOTE_WIDTH + 12;
    while (rest > px(right)) { rest -= px(right); right += 1; }
    const height = noteLines(x.note) * 16 + 12;
    const top = Math.max(0, x.row - 1);
    return `<v:shape id="_x0000_s${block * 1024 + i + 1}" type="#_x0000_t202" style="position:absolute;z-index:${i + 1};visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${left}, 12, ${top}, 4, ${right}, ${rest}, ${top + Math.floor(height / 20)}, ${Math.min(19, 4 + (height % 20))}</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${x.row}</x:Row><x:Column>${x.col}</x:Column></x:ClientData></v:shape>`;
  }).join('');
  const blocks = Array.from({ length: Math.ceil((notes.length + 1) / 1024) }, (_, i) => block + i).join(',');
  return `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${blocks}"/></o:shapelayout><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>${shapes}</xml>`;
}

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
    const v = cellValue(c);
    // Google при открытии файла заменяет число со ссылкой на текст ссылки, и суммы пропадают. Число, записанное формулой, он сохраняет
    const formula = c.f || (c.to && typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
    const f = formula ? `<f>${esc(formula)}</f>` : '';
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${s}">${f}<v>${v}</v></c>`;
    if (v === null || v === undefined || v === '') return `<c r="${ref}" s="${s}">${f}</c>`;
    return `<c r="${ref}" s="${s}" t="s"><v>${str(v)}</v></c>`;
  };
  const list = sheets.map((s, i) => ({ name: esc(tabTitle(s.name)), id: i + 1 }));
  const extra = [];
  let block = 1;
  const area = (f) => `A${f.row}:${col(f.cols - 1)}${f.last}`;
  const pages = sheets.map((sheet, n) => {
    const rows = sheet.grid.map((r, i) => `<row r="${i + 1}">${(r || []).map((c, k) => cell(`${col(k)}${i + 1}`, c)).join('')}</row>`).join('');
    const freeze = sheet.freeze ? `<pane ySplit="${sheet.freeze}" topLeftCell="A${sheet.freeze + 1}" activePane="bottomLeft" state="frozen"/>` : '';
    const at = (key) => sheet.grid.flatMap((r, row) => (r || []).flatMap((c, k) => (c && typeof c === 'object' && c[key] ? [{ ref: `${col(k)}${row + 1}`, row, col: k, [key]: c[key], v: cellValue(c) }] : [])));
    // display – что показать в ячейке с текстом: без него Google покажет вместо названия адрес ссылки
    const links = at('to').map((x) => `<hyperlink ref="${x.ref}" location="${esc(`'${tabTitle(x.to.sheet).replace(/'/g, "''")}'!${x.to.ref}`)}"${typeof x.v === 'string' ? ` display="${esc(x.v.slice(0, 255))}"` : ''}/>`).join('');
    const notes = at('note');
    if (notes.length) {
      extra.push(
        { name: `xl/comments${n + 1}.xml`, data: notesXml(notes), note: true },
        { name: `xl/drawings/vmlDrawing${n + 1}.vml`, data: framesXml(notes, sheet.widths, block) },
        { name: `xl/worksheets/_rels/sheet${n + 1}.xml.rels`, data: `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/vmlDrawing" Target="../drawings/vmlDrawing${n + 1}.vml"/><Relationship Id="rId2" Type="${REL}/comments" Target="../comments${n + 1}.xml"/></Relationships>` }
      );
      block += Math.ceil((notes.length + 1) / 1024);
    }
    return { name: `xl/worksheets/sheet${n + 1}.xml`, data: `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${REL}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0"${n ? '' : ' tabSelected="1"'} workbookViewId="0">${freeze}</sheetView></sheetViews><cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData>${sheet.filter ? `<autoFilter ref="${area(sheet.filter)}"/>` : ''}${links ? `<hyperlinks>${links}</hyperlinks>` : ''}<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>${notes.length ? '<legacyDrawing r:id="rId1"/>' : ''}</worksheet>` };
  });
  const names = sheets.map((s, i) => (s.filter
    ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${list[i].name.replace(/'/g, "''")}'!$A$${s.filter.row}:$${col(s.filter.cols - 1)}$${s.filter.last}</definedName>` : '')).join('');
  const files = [
    { name: '[Content_Types].xml', data: `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>${extra.filter((x) => x.note).map((x) => `<Override PartName="/${x.name}" ContentType="${TYPE}.comments+xml"/>`).join('')}<Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/>${list.map((s) => `<Override PartName="/xl/worksheets/sheet${s.id}.xml" ContentType="${TYPE}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${TYPE}.sharedStrings+xml"/></Types>` },
    { name: '_rels/.rels', data: `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${list.map((s) => `<sheet name="${s.name}" sheetId="${s.id}" r:id="rId${s.id}"/>`).join('')}</sheets>${names ? `<definedNames>${names}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${HEAD}<Relationships xmlns="${PKG}/relationships">${list.map((s) => `<Relationship Id="rId${s.id}" Type="${REL}/worksheet" Target="worksheets/sheet${s.id}.xml"/>`).join('')}<Relationship Id="rId${list.length + 1}" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId${list.length + 2}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: stylesXml() },
    ...pages, ...extra,
    { name: 'xl/sharedStrings.xml', data: `${HEAD}<sst xmlns="${MAIN}" count="${used}" uniqueCount="${strings.size}">${[...strings.keys()].map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>` }
  ];
  return zipBuffer(files.map((f) => ({ ...f, data: Buffer.from(f.data, 'utf8') })), now);
}
