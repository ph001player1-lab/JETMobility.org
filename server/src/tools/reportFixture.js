/**
 * Малая библиотека отчётов для автопроверки на GitHub: test/fixtures/reports.json (решение владельца 25.12).
 * Берёт проверенные отчёты из КОПИИ базы и убирает из них всё личное: остаются только слова из белого списка ниже,
 * даты и номера машин. Имена, телефоны, ники, ссылки, адреса и документы заменяются, суммы сдвигаются (и в тексте, и в
 * верном ответе). Отчёт, который после замены читается иначе, в библиотеку не берём. Репозиторий публичный — новый файл перед отправкой просмотреть глазами.
 *
 * Запуск: DATA_DIR=/папка/с/копией node src/tools/reportFixture.js [сколько] > test/fixtures/reports.json
 */
const WORDS = new Set((`
contact to deposit received location from rent days day in the delivery booking fuel total mileage time helmet helmets honda up pick
per rented by left amount return customer no adv transferred payments payment bike bikes accepted yamaha pm for returned collect will and mg office am
haval all receive already ford date r month months airport need car cars we can now yes at is xmax price note change changed rental toyota cbr company on of number
a i pls ranger transfer jolion available extension not rebel zs as forza ducati ultra account filano with come card s xadv new morning get it be have client
overtime go d byd please tracer seat child box pay was he free e ecosport km that good there this they deliver kawasaki chr c hr or altis atto if villa ready paid
xdiavel fullface face full m soon possible vulcan any open veloz rus hypermotard today hs check meteor royal enfield his dont hyundai staria next kid night our clean has said v
me just both service xsr one everest black white red blue green yellow grey gray orange wallet still only triumph special are l extra cr crv bank after earlier leave ask grand beach
updated x booked max run adult back cancelled refund driver problem battery around trident give sposter sportster harley davidson hd wants yet start waiting show building
keep work boss been ev late then equivalent confirmed unit id needed monster what again needs went documents arrived bobber passport end forget
thb usd usdt rub eur euro gbp baht dollars rubles kg cm hp cc ฿
send take took pickup picking drop off out over under before until till week weeks year years hour hours minutes min evening afternoon noon midnight tomorrow yesterday weekend
january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec
monday tuesday wednesday thursday friday saturday sunday
cash collected contract key keys oil tyre tire tires brake brakes chain engine wash washed parking insurance tax plate plates model color colour name phone number
exchange swap swapped replace replaced replacement instead same other another old broken broke repair repaired fixed fix done finish finished damage damages damaged scratch scratches scratched
deduct deducted minus plus discount half first second third last more less than about between during while also but so do does did don t s re ll ve
she her him them their its my your you us who when where why how which some many much few lot
send sent message update extend extended early until renew booking bookings order orders advance prepaid prepayment remaining remain balance rest due unpaid
long short term daily monthly weekly peak high low season rate rates
niken cb crf click pcx scoopy nmax aerox fazzio giorno lambretta vespa mt tenere r3 r7 rs ninja z versys duke ktm bmw gs scrambler panigale multistrada diavel street twin
speed tiger bonneville rocket thruxton himalayan classic continental gt interceptor cbr650r rebel300 rebel500 forza350 adv350 adv160 cb650r cb500x xadv750 transalp africa
deepal cr-v hr-v city civic jazz accord yaris fortuner camry corolla cross vios revo hilux raptor wildtrak expedition staria1 creta tesla y mg3 mg5 zsev hs dolphin seal suv sedan scooter motorbike motorcycle
patong kamala rawai karon kata bangtao bang tao chalong phuket thalang laguna surin naiharn nai harn cherngtalay maikhao mai khao airport international arrivals terminal domestic
kok kaew town beach road moo soi tambon mueang
получено нет да вернуть возврат залог аренда доставка оплата наличные в на до от и по за
`).trim().split(/\s+/));

const LIMIT = Number(process.argv[2]) || 150;
const { trustedRows, worse } = await import('../reportLibrary.js');
const { parsePlain } = await import('../journal/parse.js');
const { recordOf } = await import('../reportRecord.js');

/** Сдвинуть цифры суммы, кроме первой и нулей: 38,920 → 31,250. Число знаков и круглые суммы остаются */
const shiftDigits = (m) => m[0] + m.slice(1).replace(/[1-9]/g, (d) => String((Number(d) + 2) % 9 + 1));

/** Убрать личное: незнакомое слово → «xxx» той же длины, но не длиннее 6. sums — какая сумма какой стала */
function anonymize(text, sums) {
  return text
    // Адрес: номера домов, вилл и комнат
    .replace(/^(.*\blocation\b)(.*)$/gim, (m, a, b) => a + b.replace(/(^|[^#\d])(\d+)/g, '$10'))
    .replace(/(^|[^\d.,])\d{1,4}\/\d{1,4}(?![\d/.])/g, '$10/0')
    .replace(/(^|[^\d.,#])(\d{1,3}(?:[.,]\d{3})+)(?![\d])/g, (m, a, n) => {
      const to = shiftDigits(n);
      sums.set(Number(n.replace(/[.,]/g, '')), Number(to.replace(/[.,]/g, '')));
      return a + to;
    })
    .replace(/https?:\/\/\S+/gi, 'https://maps.app.goo.gl/xxx')
    .replace(/\S+@\S+\.\S+/g, 'xxx@xxx.xx')
    .replace(/@[^\s,;:)/]+(?=$|[\s,;:)/])/gm, '@staff')
    // Телефон: пробелы и чёрточки бывают неразрывными и невидимыми
    .replace(/\+?\d[\d\s()\-\p{Pd}\p{Cf}]{7,}\d/gu, (m) => ((m.match(/\d/g) || []).length >= 9 ? '+66 80 000 0000' : m))
    .replace(/\b\d{7,}\b/g, (m) => '0'.repeat(m.length))
    .replace(/[\p{L}\p{M}][\p{L}\p{M}\d]*/gu, (w) => {
      const low = w.toLowerCase();
      if (WORDS.has(low) || WORDS.has(low.replace(/\d+$/, '')) || w === 'staff' || /^x+$/.test(low) || ['https', 'maps', 'app', 'goo', 'gl'].includes(low)) return w;
      return (/^\p{Lu}/u.test(w) ? 'X' : 'x') + 'x'.repeat(Math.min(w.length, 6) - 1 || 1);
    });
}
/** Форма отчёта: одинаковые шаблоны с другими числами второй раз не нужны */
const shape = (text) => text.toLowerCase().replace(/\d+/g, '0').replace(/x{2,}/g, 'x').split('\n').map((l) => l.trim()).filter(Boolean).sort().join('\n');
const read = (text, ts) => { const p = parsePlain(text, new Date(ts)); return recordOf({ kind: p.kind, status: p.status, data: JSON.stringify({ plates: p.plates, fields: p.fields }) }); };
/** Верный ответ с теми же сдвинутыми суммами */
const moved = (r, sums) => Object.fromEntries(Object.entries(r).map(([k, v]) => {
  if (k === 'km' && sums.has(v)) return [k, sums.get(v)];
  return [k, v && typeof v === 'object' && sums.has(v.amount) ? { ...v, amount: sums.get(v.amount) } : v];
}));
const slim = (r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length)));

const all = [];
const seen = new Set();
for (const row of trustedRows()) {
  const sums = new Map();
  const text = anonymize(row.text, sums).trim();
  const key = shape(text);
  if (seen.has(key)) continue;
  seen.add(key);
  // Разговоры сотрудников не берём: в библиотеке — только сообщения о технике
  if (row.kind === 'note' && !/#\s?\d/.test(text)) continue;
  const known = worse(recordOf(row), read(row.text, row.ts));
  const right = moved(recordOf(row), sums);
  if (JSON.stringify(worse(right, read(text, row.ts))) !== JSON.stringify(known)) continue;
  all.push({ ts: `${row.ts.slice(0, 16)}Z`, text, right: slim(right), ...(known.length ? { known } : {}), hard: known.length > 0 || Boolean(row.edited_by) });
}
// Сначала те, на которых уже ошибались, потом поровну разных видов
const kinds = Map.groupBy(all.filter((x) => !x.hard), (x) => x.right.kind);
const picked = all.filter((x) => x.hard);
for (let i = 0; picked.length < LIMIT && [...kinds.values()].some((l) => l[i]); i += 1) for (const l of kinds.values()) if (l[i] && picked.length < LIMIT) picked.push(l[i]);
picked.sort((a, b) => a.ts.localeCompare(b.ts));
console.log(`[\n${picked.map(({ hard, ...x }) => `  ${JSON.stringify(x)}`).join(',\n')}\n]`);
console.error(`${picked.length} из ${all.length} разных: ${JSON.stringify(Object.fromEntries([...Map.groupBy(picked, (x) => x.right.kind)].map(([k, l]) => [k, l.length])))}; код пока не читает: ${picked.filter((x) => x.known).length}`);
process.exit(0);
