import { buildLedger, decimalUnits, formatDecimal } from './ledger.mjs';
import { dateSerial } from './order.mjs';

export const JOURNAL = 'Операции';
export const OVERVIEW = 'Общая статистика';
export const OPENING = 'Начальные остатки';
export const MARKER = 'P2P_BOT_MONTHLY_V1:';
export const TYPE_NAMES = { buy:'Покупка', sell:'Продажа', convert:'Конвертация' };
export const MONTHLY_HEADERS = ['№','Дата и время','Тип сделки','Из монеты','Списано монет','В монету','Получено монет','Сумма UAH','Доп. расходы UAH','Комиссия USDT','Комиссия USDC','Номинал без комиссии','Курс ордера','Контрагент','ID операции','Себестоимость UAH','Прибыль UAH','Остаток USDT','Остаток USDC','Стоимость USDT в UAH','Стоимость USDC в UAH'];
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
export function calculateReport(orders, opening, throughMonth) {
  const sorted=[...orders].sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
  const first=sorted[0]?.createdAt.slice(0,7)??throughMonth, last=sorted.at(-1)?.createdAt.slice(0,7)>throughMonth?sorted.at(-1).createdAt.slice(0,7):throughMonth;
  try {
    if (!opening) throw new Error('Нужна сверка начального остатка и расходов на него.');
    return {...buildLedger(sorted,{opening,startMonth:first,throughMonth:last}),error:null};
  } catch(error) {
    // Recorded cash flows remain useful; unknown historical cost must never become zero profit.
    return {error:error.message,operations:[],closing:null,totals:stats(sorted),months:monthRange(first,last).map(month=>({month,opening:null,closing:null,...stats(sorted.filter(o=>o.createdAt.startsWith(month)))}))};
  }
}
export function operationRow(order,index,calculation) {
 const convert=order.side==='convert',buy=order.side==='buy',asset=order.asset;
 const fees=convert?{[order.fromAsset]:order.feeFrom??0,[order.toAsset]:order.feeTo??0}:{[asset]:order.fee??0};
 return [index+1,dateSerial(order.createdAt),TYPE_NAMES[order.side],convert?order.fromAsset:buy?'UAH':asset,convert?Number(order.fromTotal):buy?'':order.total,
   convert?order.toAsset:buy?asset:'UAH',convert?Number(order.toTotal):buy?order.total:'',convert?'':order.fiat,Number(order.fiatFee??0),Number(fees.USDT??0),Number(fees.USDC??0),
   convert?'':order.nominal,convert?'':order.price,convert?'':order.counterparty,order.orderId,
   n(calculation?.costUAH),n(calculation?.realizedProfitUAH),n(calculation?.balances.USDT.quantity),n(calculation?.balances.USDC.quantity),n(calculation?.balances.USDT.costUAH),n(calculation?.balances.USDC.costUAH)];
}
function header(title,summary,opening,closing,error,note){
 const rows=Array.from({length:12},()=>[]);
 rows[1]=[title];rows[2]=[error?`Прибыль и остатки не определены: ${error}`:note];
 rows[3]=['Покупки, грн',n(summary.purchasesUAH),'','Продажи после расходов, грн',n(summary.proceedsUAH),'','Прибыль, грн',n(summary.realizedProfitUAH)];
 rows[4]=['Покупок',summary.buys,'','Продаж',summary.sells,'','Конвертаций',summary.conversions];
 rows[5]=['На начало: USDT',n(opening?.USDT.quantity),'','Стоимость, грн',n(opening?.USDT.costUAH)];
 rows[6]=['На начало: USDC',n(opening?.USDC.quantity),'','Стоимость, грн',n(opening?.USDC.costUAH)];
 rows[7]=['На конец: USDT',n(closing?.USDT.quantity),'','Стоимость, грн',n(closing?.USDT.costUAH)];
 rows[8]=['На конец: USDC',n(closing?.USDC.quantity),'','Стоимость, грн',n(closing?.USDC.costUAH)];
 rows[9]=['Комиссии USDT',n(summary.fees.USDT),'','Комиссии USDC',n(summary.fees.USDC),'','Комиссии и расходы UAH',n(summary.fees.UAH)];
 return rows;
}
export function workbookViews(orders, opening, throughMonth) {
 const sorted=[...orders].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)),report=calculateReport(sorted,opening,throughMonth);
 const byId=new Map(report.operations.map(o=>[`${o.side==='convert'?'convert':'p2p'}:${o.orderId}`,o]));
 const rows=sorted.map((o,index)=>operationRow(o,index,byId.get(`${o.side==='convert'?'convert':'p2p'}:${o.orderId}`)));
 const totalOpening=report.months[0]?.opening??null;
 const journal=header('Все операции',report.totals,totalOpening,report.closing,report.error,'Ввод и исправления — здесь или через бота. После ручных изменений отправь боту /refresh.');
 journal[0]=[MARKER+'journal'];journal[11]=MONTHLY_HEADERS;
 const views=[{title:JOURNAL,role:'journal',rows:[...journal,...rows]}];
 for(const month of report.months){
  const head=header(month.month,month,month.opening,month.closing,report.error,'Этот лист обновляется автоматически. Исправляй исходные данные на листе «Операции», затем /refresh в боте.');
  head[0]=[MARKER+month.month];head[11]=MONTHLY_HEADERS;
  views.push({title:month.month,role:month.month,rows:[...head,...rows.filter((row,index)=>sorted[index].createdAt.startsWith(month.month))]});
 }
 const overview=header('Общая статистика',report.totals,totalOpening,report.closing,report.error,'Прибыль — сумма результатов месяцев. Текущий остаток — на последнюю дату, без сложения остатков разных месяцев.');
 overview[0]=[MARKER+'overview'];overview[11]=['Месяц','Покупки UAH','Продажи UAH','Прибыль UAH','Конвертаций','USDT на конец','USDC на конец','Стоимость USDT UAH','Стоимость USDC UAH'];
 views.push({title:OVERVIEW,role:'overview',rows:[...overview,...report.months.map(m=>[m.month,n(m.purchasesUAH),n(m.proceedsUAH),n(m.realizedProfitUAH),m.conversions,n(m.closing?.USDT.quantity),n(m.closing?.USDC.quantity),n(m.closing?.USDT.costUAH),n(m.closing?.USDC.costUAH)])]});
 return {views,report};
}
