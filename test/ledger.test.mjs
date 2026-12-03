import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLedger } from '../src/ledger.mjs';
const op = (id, date, fields) => ({ orderId:id,createdAt:date,status:'completed',...fields });
const buy = (id, date, total, fiat, fields={}) => op(id,date,{side:'buy',asset:'USDT',total,fiat,fee:0,...fields});
const sell = (id, date, total, fiat, fields={}) => op(id,date,{side:'sell',asset:'USDT',total,fiat,fee:0,...fields});
const convert = (id, date, fromTotal, toTotal, fields={}) => op(id,date,{side:'convert',fromAsset:'USDT',toAsset:'USDC',fromTotal,toTotal,...fields});

test('Конвертация переносит затраты в USDC, не создавая доход и не приравнивая монеты 1:1',()=>{
 const result=buildLedger([buy('b','2026-12-01 10:00:00','100','4600'),convert('c','2026-12-02 10:00:00','100','99.86')]);
 assert.deepEqual(result.closing.USDT,{quantity:'0',costUAH:'0'});
 assert.deepEqual(result.closing.USDC,{quantity:'99.86',costUAH:'4600'});
 assert.equal(result.totals.realizedProfitUAH,'0');assert.equal(result.totals.purchasesUAH,'4600');assert.equal(result.totals.proceedsUAH,'0');
});

test('Комиссии, уже включённые в списание и получение, не списываются второй раз',()=>{
 const result=buildLedger([buy('b','2026-12-01 10:00:00','100','4600',{fee:'0.1',fiatFee:'10'}),
  convert('c','2026-12-02 10:00:00','40','39.9',{fiatFee:'2',fees:[{asset:'USDT',amount:'0.01'},{asset:'USDC',amount:'0.02'}]})]);
 assert.deepEqual(result.closing.USDT,{quantity:'60',costUAH:'2766'});
 assert.deepEqual(result.closing.USDC,{quantity:'39.9',costUAH:'1846'});
 assert.deepEqual(result.totals.fees,{USDT:'0.11',USDC:'0.02',UAH:'12'});
});

test('Новая покупка меняет среднюю только для последующих продаж',()=>{
 const before=[buy('b','2026-11-01 10:00:00','100','4600'),sell('s','2026-11-02 10:00:00','50','2400')];
 const first=buildLedger(before), later=buildLedger([...before,buy('b2','2026-11-03 10:00:00','50','2500')]);
 assert.equal(first.operations[1].realizedProfitUAH,'100');assert.equal(later.operations[1].realizedProfitUAH,'100');
 assert.deepEqual(later.closing.USDT,{quantity:'100',costUAH:'4800'});
});

test('Декабрь → январь переносит количество и себестоимость, пустой месяц тоже сохраняет остаток',()=>{
 const result=buildLedger([buy('b','2026-12-31 23:00:00','100','4600'),sell('s','2027-02-01 10:00:00','25','1200')]);
 assert.deepEqual(result.months.map(m=>m.month),['2026-12','2027-01','2027-02']);
 assert.deepEqual(result.months[1].opening.USDT,{quantity:'100',costUAH:'4600'});
 assert.deepEqual(result.months[1].closing,result.months[2].opening);
 assert.deepEqual(result.closing.USDT,{quantity:'75',costUAH:'3450'});
 assert.equal(result.totals.realizedProfitUAH,'50');
});

test('Начальный остаток не является покупкой или прибылью нового месяца',()=>{
 const result=buildLedger([sell('s','2026-12-02 10:00:00','10','480')],{opening:{USDT:{quantity:'20',costUAH:'920'}},startMonth:'2026-12'});
 assert.equal(result.months[0].opening.USDT.quantity,'20');assert.equal(result.totals.purchasesUAH,'0');
 assert.equal(result.totals.realizedProfitUAH,'20');assert.deepEqual(result.closing.USDT,{quantity:'10',costUAH:'460'});
});

test('Продажа всего остатка USDC после конвертации оставляет ровно нулевую себестоимость',()=>{
 const result=buildLedger([buy('b','2026-12-01 10:00:00','100','4600'),convert('c','2026-12-02 10:00:00','100','99.86'),
  sell('s','2026-12-03 10:00:00','99.86','4800',{asset:'USDC',fee:'0.1',fiatFee:'10'})]);
 assert.deepEqual(result.closing.USDC,{quantity:'0',costUAH:'0'});assert.equal(result.totals.realizedProfitUAH,'190');
 assert.equal(result.totals.proceedsUAH,'4790');
});

test('Поздно присланные операции сортируются по времени, а повторный расчёт даёт те же итоги',()=>{
 const data=[sell('s','2026-12-03 10:00:00','50','2400'),buy('b','2026-12-01 10:00:00','100','4600')];
 const original=JSON.stringify(data),first=buildLedger(data);
 assert.deepEqual(first,buildLedger(data));assert.equal(JSON.stringify(data),original);
 assert.deepEqual(first.operations.map(x=>x.orderId),['b','s']);assert.equal(first.totals.realizedProfitUAH,'100');
});

test('Недостаток монет, неизвестная себестоимость, дубль и неподтверждённая операция не скрываются',()=>{
 const b=buy('b','2026-12-01 10:00:00','100','4600');
 assert.throws(()=>buildLedger([sell('s','2026-12-03 10:00:00','1','48')]),/Недостаточен остаток/);
 assert.throws(()=>buildLedger([],{opening:{USDT:{quantity:'100'}},startMonth:'2026-12'}),/Начальная себестоимость/);
 assert.throws(()=>buildLedger([b,{...b}]),/Повтор/);
 assert.throws(()=>buildLedger([{...b,status:'pending'}]),/неподтверждённую/);
});
