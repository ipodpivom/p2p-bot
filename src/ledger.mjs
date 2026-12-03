import { ASSETS, validDate } from './order.mjs';

const SCALE = 100000000n;
// Quantities and UAH cost bases use eight fixed decimal places. Display rounding
// must never change the balances passed to the following operation or month.
function units(value, label, positive = false) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${label}: нужно конечное число.`);
    if(Math.abs(value-Number(value.toFixed(8)))>1e-12)throw new Error(`${label}: допустимо не больше 8 знаков после запятой.`);
    value = value.toFixed(8);
  }
  const match = String(value ?? '').replace(',', '.').match(/^(\d+)(?:\.(\d{1,8}))?$/);
  if (!match) throw new Error(`${label}: нужно неотрицательное число с точностью до 8 знаков.`);
  const result = BigInt(match[1]) * SCALE + BigInt((match[2] ?? '').padEnd(8, '0'));
  if (positive && result === 0n) throw new Error(`${label}: нужно число больше нуля.`);
  return result;
}
function decimal(value) {
  const sign = value < 0n ? '-' : '', absolute = value < 0n ? -value : value;
  const tail = String(absolute % SCALE).padStart(8, '0').replace(/0+$/, '');
  return `${sign}${absolute / SCALE}${tail ? `.${tail}` : ''}`;
}
export { units as decimalUnits, decimal as formatDecimal };
const blankStats = () => ({ purchasesUAH: 0n, proceedsUAH: 0n, conversionExpensesUAH: 0n,
  realizedProfitUAH: 0n, buys: 0, sells: 0, conversions: 0, fees: { USDT: 0n, USDC: 0n, UAH: 0n } });
const statsView = stats => Object.fromEntries(Object.entries(stats).map(([key, value]) =>
  [key, key === 'fees' ? Object.fromEntries(Object.entries(value).map(([asset, fee]) => [asset, decimal(fee)])) : typeof value === 'bigint' ? decimal(value) : value]));
const monthValid = month => /^20\d{2}-(?:0[1-9]|1[0-2])$/.test(month ?? '');
const nextMonth = month => {
  const [year, number] = month.split('-').map(Number);
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
};

/** Moving average cost for internal trading reports, with cost-preserving conversion.
 * P2P total is the actual wallet credit/debit, already including the exchange fee.
 * Conversion fromTotal includes source fees; toTotal is received NET of target fees.
 * fiatFee is an additional UAH expense; native fee fields are reported, not deducted twice.
 * opening is the balance immediately before startMonth, not a purchase in that month.
 */
export function buildLedger(input, { opening = {}, startMonth, throughMonth } = {}) {
  const balances = Object.fromEntries(ASSETS.map(asset => {
    const item = opening[asset];
    const quantity = item ? units(item.quantity, `Начальный остаток ${asset}`) : 0n;
    const costUAH = item ? units(item.costUAH, `Начальная себестоимость ${asset}`) : 0n;
    if (quantity === 0n && costUAH !== 0n) throw new Error(`Нет ${asset}, но указана его себестоимость.`);
    return [asset, { quantity, costUAH }];
  }));
  for (const asset of Object.keys(opening)) if (!ASSETS.includes(asset)) throw new Error(`Неизвестная монета ${asset}.`);
  const view = () => Object.fromEntries(ASSETS.map(asset => [asset, {
    quantity: decimal(balances[asset].quantity), costUAH: decimal(balances[asset].costUAH),
  }]));
  const requireAsset = asset => { if (!ASSETS.includes(asset)) throw new Error('Нужна монета USDT или USDC.'); return balances[asset]; };
  const remove = (asset, quantity) => {
    const balance = requireAsset(asset);
    if (quantity > balance.quantity) throw new Error(`Недостаточен остаток ${asset}: проверь начальный остаток и пропущенные операции.`);
    const cost = quantity === balance.quantity ? balance.costUAH :
      (balance.costUAH * quantity + balance.quantity / 2n) / balance.quantity;
    balance.quantity -= quantity; balance.costUAH -= cost;
    return cost;
  };
  const add = (asset, quantity, cost) => {
    const balance = requireAsset(asset); balance.quantity += quantity; balance.costUAH += cost;
  };
  const ids = new Set();
  const operations = input.map((order, sequence) => {
    if (!validDate(order.createdAt)) throw new Error('У операции нет корректной даты и времени.');
    if (order.status !== 'completed') throw new Error('Нельзя учитывать неподтверждённую операцию.');
    if (!['buy', 'sell', 'convert'].includes(order.side)) throw new Error('Неизвестный тип операции.');
    if (typeof order.orderId !== 'string' || !order.orderId.trim()) throw new Error('У операции нужен строковый идентификатор.');
    const key = `${order.side === 'convert' ? 'convert' : 'p2p'}:${order.orderId}`;
    if (ids.has(key)) throw new Error(`Повтор операции ${order.orderId}.`);
    ids.add(key); return { ...order, sequence };
  }).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.sequence - b.sequence);
  const first = startMonth ?? operations[0]?.createdAt.slice(0, 7) ?? throughMonth;
  const last = throughMonth ?? operations.at(-1)?.createdAt.slice(0, 7) ?? first;
  if (!first && !last) return { months: [], operations: [], totals: statsView(blankStats()), closing: view() };
  if (!monthValid(first) || !monthValid(last) || first > last) throw new Error('Некорректный диапазон месяцев.');
  if (operations.some(order => order.createdAt.slice(0, 7) < first || order.createdAt.slice(0, 7) > last)) throw new Error('Операция находится вне выбранного диапазона месяцев.');
  const months = [], rows = [], totals = blankStats();
  let position = 0;
  for (let month = first; month <= last; month = nextMonth(month)) {
    const monthOpening = view(), stats = blankStats();
    const fee = (asset, amount) => { stats.fees[asset] += amount; totals.fees[asset] += amount; };
    const count = (key, value) => { stats[key] += value; totals[key] += value; };
    while (position < operations.length && operations[position].createdAt.startsWith(month)) {
      const order = operations[position++], extra = units(order.fiatFee ?? 0, 'Расходы в гривнах');
      let cost = 0n, profit = 0n;
      if (order.side === 'convert') {
        requireAsset(order.fromAsset); requireAsset(order.toAsset);
        if (order.fromAsset === order.toAsset) throw new Error('Для конвертации нужны разные монеты.');
        const debit = units(order.fromTotal, 'Списано при конвертации', true), credit = units(order.toTotal, 'Получено при конвертации', true);
        cost = remove(order.fromAsset, debit) + extra; add(order.toAsset, credit, cost);
        const nativeFees = order.fees ?? [{ asset: order.fromAsset, amount: order.feeFrom ?? 0 }, { asset: order.toAsset, amount: order.feeTo ?? 0 }];
        for (const nativeFee of nativeFees) {
          requireAsset(nativeFee.asset); fee(nativeFee.asset, units(nativeFee.amount, 'Комиссия конвертации'));
        }
        count('conversions', 1); count('conversionExpensesUAH', extra);
      } else {
        requireAsset(order.asset);
        const quantity = units(order.total, 'Движение монет', true), fiat = units(order.fiat, 'Сумма в гривнах', true);
        fee(order.asset, units(order.fee ?? 0, 'Комиссия биржи'));
        if (order.side === 'buy') {
          cost = fiat + extra; add(order.asset, quantity, cost); count('buys', 1); count('purchasesUAH', cost);
        } else {
          cost = remove(order.asset, quantity); profit = fiat - extra - cost;
          count('sells', 1); count('proceedsUAH', fiat - extra); count('realizedProfitUAH', profit);
        }
      }
      fee('UAH', extra);
      rows.push({ orderId: order.orderId, createdAt: order.createdAt, side: order.side, month,
        costUAH: decimal(cost), realizedProfitUAH: decimal(profit), balances: view() });
    }
    months.push({ month, opening: monthOpening, closing: view(), ...statsView(stats) });
  }
  return { months, operations: rows, totals: statsView(totals), closing: view() };
}
