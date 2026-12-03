import { buildLedger, decimalUnits, formatDecimal } from './ledger.mjs';
import { dateSerial } from './order.mjs';

export const JOURNAL = 'Операции';
export const OVERVIEW = 'Общая статистика';
export const OPENING = 'Начальные остатки';
export const MARKER = 'P2P_BOT_MONTHLY_V1:';
export const STYLE_SUFFIX = ':cards-v2';
export const TYPE_NAMES = { buy:'Покупка', sell:'Продажа', convert:'Конвертация' };
export const MONTHLY_HEADERS = ['№','Дата и время','Тип сделки','Из монеты','Списано монет','В монету','Получено монет','Сумма UAH','Доп. расходы UAH','Комиссия USDT','Комиссия USDC','Номинал без комиссии','Курс ордера','Контрагент','ID операции','Себестоимость UAH','Прибыль UAH','Остаток USDT','Остаток USDC','Стоимость USDT в UAH','Стоимость USDC в UAH'];
export const MONTH_VIEW_HEADERS = ['№','Дата и время','Тип сделки','Монета / обмен','Контрагент','Сумма, ₴','Курс ордера','Без комиссии','Комиссия','Зачислено / списано','Факт. курс, ₴','Прибыль, ₴','ID операции'];
const n = value => value == null ? '' : Number(value);
const types = Object.fromEntries(Object.entries(TYPE_NAMES).map(([key,value])=>[value,key]));
export function readOperation(row) {
  const side = types[row[2]];
  if (!side) throw new Error('В типе сделки выбери Покупка, Продажа или Конвертация.');
  const createdAt = typeof row[1] === 'number' ? new Date(Math.round((row[1]-25569)*86400)*1000).toISOString().slice(0,19).replace('T',' ') : String(row[1]??'');
  const order = { side,status:'completed',orderId:String(row[14]??''),createdAt,fiatFee:n(row[8])||0 };
  if (side==='convert') return {...order,fromAsset:row[3],fromTotal:row[4],toAsset:row[5],toTotal:row[6],feeFrom:n(row[row[3]==='USDT'?9:10])||0,feeTo:n(row[row[5]==='USDT'?9:10])||0};
  const asset = side==='buy'?row[5]:row[3];
  return {...order,asset,currency:'UAH',total:n(side==='buy'?row[6]:row[4]),fiat:n(row[7]),fee:n(row[asset==='USDT'?9:10])||0,nominal:n(row[11]),price:n(row[12]),counterparty:String(row[13]??'')};
}

function stats(orders) {
  const values={purchasesUAH:0n,proceedsUAH:0n,conversionExpensesUAH:0n,buys:0,sells:0,conversions:0,fees:{USDT:0n,USDC:0n,UAH:0n}};
  for(const o of orders){
    const extra=decimalUnits(o.fiatFee??0,'Расходы');values.fees.UAH+=extra;
    if(o.side==='convert'){
      values.conversions++;values.conversionExpensesUAH+=extra;
      values.fees[o.fromAsset]+=decimalUnits(o.feeFrom??0,'Комиссия');values.fees[o.toAsset]+=decimalUnits(o.feeTo??0,'Комиссия');
    }else{
      values.fees[o.asset]+=decimalUnits(o.fee??0,'Комиссия');
      const fiat=decimalUnits(o.fiat,'Гривны');
      if(o.side==='buy'){values.buys++;values.purchasesUAH+=fiat+extra;}else{values.sells++;values.proceedsUAH+=fiat-extra;}
    }
  }
  return {...values,purchasesUAH:formatDecimal(values.purchasesUAH),proceedsUAH:formatDecimal(values.proceedsUAH),conversionExpensesUAH:formatDecimal(values.conversionExpensesUAH),realizedProfitUAH:null,fees:Object.fromEntries(Object.entries(values.fees).map(([a,v])=>[a,formatDecimal(v)]))};
}
function monthRange(first,last){
 const result=[];for(let month=first;month<=last;){result.push(month);const[y,m]=month.split('-').map(Number);month=m===12?`${y+1}-01`:`${y}-${String(m+1).padStart(2,'0')}`;}return result;
}
export function calculateReport(orders, opening, throughMonth, estimate = null) {
  const sorted=[...orders].sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
  const first=sorted[0]?.createdAt.slice(0,7)??throughMonth, last=sorted.at(-1)?.createdAt.slice(0,7)>throughMonth?sorted.at(-1).createdAt.slice(0,7):throughMonth;
  try {
    if (!opening && !estimate) throw new Error('Нужна сверка начального остатка и расходов на него.');
    // An explicit per-workbook estimate never replaces actual opening data.
    // The shortage is funded once, with its full chosen cost expensed once below.
    const estimated = !opening && !!estimate;
    const effectiveOpening = opening ?? {USDT:{quantity:estimate.quantityUSDT,costUAH:0},USDC:{quantity:0,costUAH:0}};
    const report = buildLedger(sorted,{opening:effectiveOpening,startMonth:first,throughMonth:last});
    report.estimated = estimated; report.adjustmentUAH = '0';
    for (const month of report.months) month.adjustmentUAH = '0';
    if (estimated) {
      const expense = decimalUnits(estimate.expenseUAH,'Поправка прибыли'), month = report.months.find(m=>m.month===estimate.month);
      if (!month) throw new Error('Месяц поправки должен входить в историю журнала.');
      month.adjustmentUAH = formatDecimal(expense);
      month.realizedProfitUAH = formatDecimal(decimalUnitsSigned(month.realizedProfitUAH)-expense);
      report.adjustmentUAH = formatDecimal(expense);
      report.totals.realizedProfitUAH = formatDecimal(decimalUnitsSigned(report.totals.realizedProfitUAH)-expense);
      month.fees.UAH = formatDecimal(decimalUnits(month.fees.UAH,'Расходы')+expense);
      report.totals.fees.UAH = formatDecimal(decimalUnits(report.totals.fees.UAH,'Расходы')+expense);
      report.notice = `Расчётная статистика: добавлено ${estimate.quantityUSDT} USDT к старту; из прибыли ${estimate.month} вычтено ${Number(estimate.expenseUAH).toFixed(2)} ₴. Начальная история не восстановлена.`;
    }
    return {...report,error:null};
  } catch(error) {
    // Recorded cash flows remain useful; unknown historical cost must never become zero profit.
    return {error:error.message,operations:[],closing:null,totals:stats(sorted),months:monthRange(first,last).map(month=>({month,opening:null,closing:null,...stats(sorted.filter(o=>o.createdAt.startsWith(month)))}))};
  }
}
const decimalUnitsSigned = value => String(value).startsWith('-') ? -decimalUnits(String(value).slice(1),'Прибыль') : decimalUnits(value,'Прибыль');
export function operationRow(order,index,calculation) {
 const convert=order.side==='convert',buy=order.side==='buy',asset=order.asset;
 const fees=convert?{[order.fromAsset]:order.feeFrom??0,[order.toAsset]:order.feeTo??0}:{[asset]:order.fee??0};
 return [index+1,dateSerial(order.createdAt),TYPE_NAMES[order.side],convert?order.fromAsset:buy?'UAH':asset,convert?Number(order.fromTotal):buy?'':order.total,
   convert?order.toAsset:buy?asset:'UAH',convert?Number(order.toTotal):buy?order.total:'',convert?'':order.fiat,Number(order.fiatFee??0),Number(fees.USDT??0),Number(fees.USDC??0),
   convert?'':order.nominal,convert?'':order.price,convert?'':order.counterparty,order.orderId,
   n(calculation?.costUAH),n(calculation?.realizedProfitUAH),n(calculation?.balances.USDT.quantity),n(calculation?.balances.USDC.quantity),n(calculation?.balances.USDT.costUAH),n(calculation?.balances.USDC.costUAH)];
}
export function monthViewRow(order,index,calculation) {
 const convert=order.side==='convert',coin=convert?`${order.fromAsset} → ${order.toAsset}`:order.asset;
 const fee=convert?`${order.feeFrom??0} ${order.fromAsset} / ${order.feeTo??0} ${order.toAsset}`:`${order.fee??0} ${order.asset}`;
 return [index+1,dateSerial(order.createdAt),TYPE_NAMES[order.side],coin,convert?'':order.counterparty,convert?'':order.fiat,
   convert?'':order.price,convert?'':order.nominal,fee,convert?`${order.fromTotal} → ${order.toTotal}`:order.total,
   convert?'':order.fiat/order.total,order.side==='sell'?n(calculation?.realizedProfitUAH):'',order.orderId];
}
function header(title,summary,opening,closing,error,note,notice){
 const rows=Array.from({length:12},()=>[]);
 const put=(row,col,value)=>{rows[row][col]=value;};
 rows[1]=[title];rows[2]=[error?`Нужна сверка: ${error}`:notice??note];
 for(const [col,label] of [[0,'ВЛОЖЕНО · ПОКУПКИ'],[2,'ПОЛУЧЕНО · ПРОДАЖИ'],[4,'ОСТАТОК МОНЕТ'],[7,'КОМИССИИ И РАСХОДЫ'],[9,'ПРИБЫЛЬ И ROI']])put(3,col,label);
 const costSold=Number(summary.proceedsUAH)-Number(summary.realizedProfitUAH);
 for(const [col,value] of [[0,n(summary.purchasesUAH)],[2,n(summary.proceedsUAH)],[4,closing?`${closing.USDT.quantity} USDT`:'—'],[7,`${summary.fees.USDT} USDT`],[9,n(summary.realizedProfitUAH)]])put(4,col,value);
 for(const [col,value] of [[0,'КУПЛЕНО МОНЕТ · НЕТТО'],[2,'ПРОДАНО МОНЕТ · СПИСАНО'],[4,'ОСТАТОК USDC'],[7,'КОМИССИИ USDC'],[9,'ДОХОДНОСТЬ ПРОДАННЫХ МОНЕТ']])put(5,col,value);
 for(const [col,value] of [[0,summary.purchaseCoins],[2,summary.saleCoins],[4,closing?`${closing.USDC.quantity} USDC`:'—'],[7,`${summary.fees.USDC} USDC`],[9,summary.realizedProfitUAH==null||costSold<=0?'':Number(summary.realizedProfitUAH)/costSold]])put(6,col,value);
 for(const [col,value] of [[0,`Покупок: ${summary.buys}`],[2,`Продаж: ${summary.sells} · Конвертаций: ${summary.conversions}`],[4,'СТОИМОСТЬ ОСТАТКА'],[7,'ДОП. РАСХОДЫ В ГРИВНАХ'],[9,notice?'РАСЧЁТНЫЙ РЕЗУЛЬТАТ':'РЕЗУЛЬТАТ ПО ЖУРНАЛУ']])put(7,col,value);
 for(const [col,value] of [[0,'С учетом комиссии в монетах'],[2,'С учетом расходов в гривнах'],[4,closing?Number(closing.USDT.costUAH)+Number(closing.USDC.costUAH):''],[7,n(summary.fees.UAH)],[9,Number(summary.adjustmentUAH??0)>0?`Поправка: −${Number(summary.adjustmentUAH).toFixed(2)} ₴`:'Поправка: 0,00 ₴']])put(8,col,value);
 rows[9]=[opening?`На начало: ${opening.USDT.quantity} USDT · ${opening.USDC.quantity} USDC. ${note}`:note];
 rows[10]=['СВОДКА ПО МЕСЯЦАМ'];
 return rows;
}
export function workbookViews(orders, opening, throughMonth, estimate=null) {
 const sorted=[...orders].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)),report=calculateReport(sorted,opening,throughMonth,estimate);
 const volume=(list,side)=>['USDT','USDC'].map(asset=>`${formatDecimal(list.filter(o=>o.side===side&&o.asset===asset).reduce((sum,o)=>sum+decimalUnits(o.total,'Количество'),0n))} ${asset}`).join(' · ');
 report.totals.purchaseCoins=volume(sorted,'buy');report.totals.saleCoins=volume(sorted,'sell');
 for(const month of report.months){const list=sorted.filter(o=>o.createdAt.startsWith(month.month));month.purchaseCoins=volume(list,'buy');month.saleCoins=volume(list,'sell');}
 const byId=new Map(report.operations.map(o=>[`${o.side==='convert'?'convert':'p2p'}:${o.orderId}`,o]));
 const rows=sorted.map((o,index)=>operationRow(o,index,byId.get(`${o.side==='convert'?'convert':'p2p'}:${o.orderId}`)));
 const totalOpening=report.months[0]?.opening??null;
 const journal=header('P2P · Журнал операций', {...report.totals,adjustmentUAH:report.adjustmentUAH},totalOpening,report.closing,report.error,'Ввод и исправления — здесь или через бота. После правок: /refresh.',report.notice);
 journal[0]=[MARKER+'journal'+STYLE_SUFFIX];journal[10]=['ЖУРНАЛ ОПЕРАЦИЙ · USDT / USDC'];journal[11]=MONTHLY_HEADERS;
 const views=[{title:JOURNAL,role:'journal',rows:[...journal,...rows]}];
 for(const month of report.months){
  const head=header(`P2P · ${month.month}`,month,month.opening,month.closing,report.error,'Правки — на листе «Операции», затем /refresh в боте.',report.notice);
  head[0]=[MARKER+month.month+STYLE_SUFFIX];head[10]=['ЖУРНАЛ ОПЕРАЦИЙ · USDT / USDC'];head[11]=MONTH_VIEW_HEADERS;
  views.push({title:month.month,role:month.month,rows:[...head,...sorted.flatMap((o,index)=>o.createdAt.startsWith(month.month)?[monthViewRow(o,index,byId.get(`${o.side==='convert'?'convert':'p2p'}:${o.orderId}`))]:[])]});
 }
 const overview=header('P2P · Общая статистика', {...report.totals,adjustmentUAH:report.adjustmentUAH},totalOpening,report.closing,report.error,'Прибыль — сумма месяцев. Остатки — на последнюю дату.',report.notice);
 overview[0]=[MARKER+'overview'+STYLE_SUFFIX];overview[11]=['Месяц','Покупки, ₴','Продажи, ₴','Прибыль, ₴','Конвертаций','USDT на конец','USDC на конец','Стоимость USDT, ₴','Стоимость USDC, ₴'];
 views.push({title:OVERVIEW,role:'overview',rows:[...overview,...report.months.map(m=>[m.month,n(m.purchasesUAH),n(m.proceedsUAH),n(m.realizedProfitUAH),m.conversions,n(m.closing?.USDT.quantity),n(m.closing?.USDC.quantity),n(m.closing?.USDT.costUAH),n(m.closing?.USDC.costUAH)])]});
 return {views,report};
}
