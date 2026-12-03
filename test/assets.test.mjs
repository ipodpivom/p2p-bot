import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseOcr } from '../src/parser.mjs';
import { validate, preview, applyEdit } from '../src/order.mjs';
import { buttons } from '../src/bot.mjs';
import { Sheets } from '../src/sheets.mjs';
const fixture=name=>JSON.parse(readFileSync(new URL(`fixtures/${name}.json`,import.meta.url)));

test('Завершённые USDC-продажи RU и UK сохраняют все восемь знаков и комиссии',()=>{
 for(const [name,expected] of [
  ['usdc-sell-uk',{side:'sell',status:'completed',asset:'USDC',currency:'UAH',fiat:1000,price:47.8,nominal:20.92050209,fee:0.0209205,total:20.94142259,orderId:'20260000000000000009',createdAt:'2026-01-07 16:42:29',counterparty:'SampleUSDCBuyer009'}],
  ['usdc-sell-ru',{side:'sell',status:'completed',asset:'USDC',currency:'UAH',fiat:2100,price:47.54,nominal:44.17332772,fee:0.04417332,total:44.21750104,orderId:'20260000000000000010',createdAt:'2026-01-07 23:21:13',counterparty:'SampleUSDCBuyer010'}],
 ]) {
  const order=parseOcr(fixture(name)); assert.deepEqual(order,expected);assert.deepEqual(validate(order).errors,[]);
  const card=preview(order,'sample');assert.ok(card.includes('Монета: USDC'));assert.ok(card.includes('Комиссия, USDC:'));assert.ok(!card.includes('₴/USDT'));
 }
});

test('USDC-покупка, редактирование монеты и неизвестная монета',()=>{
 const input=fixture('buy');for(const word of input.words)word.text=word.text.replaceAll('USDT','USDC');
 const order=parseOcr(input);assert.equal(order.asset,'USDC');assert.equal(order.total,14.25);assert.deepEqual(validate(order).errors,[]);
 assert.equal(applyEdit(order,'asset=usdt').asset,'USDT');
 assert.ok(validate(applyEdit(order,'asset=ETH')).errors.length);
});

test('Монета берётся из ордера, а не из ника; конфликт монет блокирует подтверждение',()=>{
 const input=fixture('usdc-sell-uk');for(const word of input.words)if(word.text==='SampleUSDCBuyer009')word.text='USDT_Seller';
 assert.equal(parseOcr(input).asset,'USDC');
 const amount=input.words.find(word=>word.source==='full'&&word.text==='USDC'&&word.y>0.35&&word.y<0.45);amount.text='USDT';
 const order=parseOcr(input);assert.equal(order.asset,null);assert.ok(validate(order).errors.length);
 assert.ok(!buttons('sample',order).inline_keyboard.flat().some(button=>button.callback_data.startsWith('save:')));
});

test('Экран котировки или подтверждения конвертации не является завершённым P2P-ордером',()=>{
 for(const name of ['convert-quote','convert-confirm']){
  const order=parseOcr(fixture(name));assert.notEqual(order.status,'completed');assert.ok(validate(order).errors.length);
  assert.ok(!buttons('sample',order).inline_keyboard.flat().some(button=>button.callback_data.startsWith('save:')));
 }
});

test('USDC не записывается в существующий журнал USDT без выбранного способа учёта',async()=>{
 let requests=0;
 const sheet=new Sheets({sheetName:'P2P Учет'},async()=>{requests++;throw Error('Unexpected request');});
 await assert.rejects(sheet.save(parseOcr(fixture('usdc-sell-uk'))),/предназначен для USDT/);
 assert.equal(requests,0);
});
