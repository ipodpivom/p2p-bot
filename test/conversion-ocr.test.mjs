import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {parseOcr} from '../src/parser.mjs';
import {validate,preview} from '../src/order.mjs';
import {Bot,buttons} from '../src/bot.mjs';
import {Store} from '../src/store.mjs';

// Synthetic receipts: no personal screenshot, exchange ID or counterparty data.
function receipt(language='ru',reverse=false){
 const names={ru:['Детали конвертации','Успешно','Из','В','Комиссии','Дата','ID ордера'],uk:['Деталі конвертації','Успішно','З','У','Комісія','Час створення','ID ордера'],en:['Conversion details','Completed','From','To','Fees','Date','Order ID']}[language];
 const words=[];
 const add=(text,x,y,source='full')=>text.split(' ').forEach((s,i)=>words.push({text:s,x:x+i*.09,y,width:.08,height:.015,confidence:95,source}));
 const row=(label,value,y)=>{add(label,.07,y);add(value,.61,y);add(value,.61,y,'right');};
 const from=reverse?'USDC':'USDT',to=reverse?'USDT':'USDC';
 add(names[0],.07,.08);add(names[1],.35,.17);
 row(names[2],`50,12345678 ${from}`,.30);
 row(names[3],`50,01234567 ${to}`,.41);
 row(names[4],`0,01000001 ${to}`,.52);
 row(names[5],'2026-01-08 16:55:00',.65);
 row(names[6],'20260000000000001234',.72);
 return {words};
}
const parsed=()=>parseOcr(receipt());

test('RU, UK and EN conversion receipts preserve net amounts, fee, timestamp and text ID in both directions',()=>{
 for(const language of ['ru','uk','en'])for(const reverse of [false,true]){
  const order=parseOcr(receipt(language,reverse));
  assert.deepEqual(order,{side:'convert',status:'completed',fromAsset:reverse?'USDC':'USDT',fromTotal:50.12345678,toAsset:reverse?'USDT':'USDC',toTotal:50.01234567,feeFrom:0,feeTo:.01000001,fiatFee:0,orderId:'20260000000000001234',createdAt:'2026-01-08 16:55:00',captureKind:'conversion'});
  assert.deepEqual(validate(order).errors,[]);
 }
});

test('Rate and background wallet balance cannot become the conversion amounts',()=>{
 const input=receipt();
 input.words.push({text:'999999 USDT',x:.62,y:.01,width:.3,height:.015,source:'right',confidence:90});
 input.words.push({text:'1 USDT = 0.998 USDC',x:.2,y:.36,width:.6,height:.015,source:'full',confidence:90});
 assert.equal(parseOcr(input).fromTotal,50.12345678);assert.equal(parseOcr(input).toTotal,50.01234567);
});

test('Missing fees, ID or date require correction and are not invented',()=>{
 for(const [y,field] of [[.52,'fee'],[.65,'createdAt'],[.72,'orderId']]){
  const input=receipt();input.words=input.words.filter(w=>w.y!==y);
  const order=parseOcr(input);assert.ok(validate(order).errors.some(e=>e.includes(field)));
  assert.ok(!buttons('sample',order).inline_keyboard.flat().some(b=>b.callback_data.startsWith('save:')));
 }
});

test('Disagreement between OCR passes blocks the amount instead of choosing one',()=>{
 const input=receipt();for(const w of input.words)if(w.source==='right'&&w.y===.30&&w.text==='50,12345678')w.text='50,12345679';
 assert.equal(parseOcr(input).fromTotal,null);
});

test('Pending and preview screens never become completed even if they contain success text behind a dialog',()=>{
 for(const name of ['convert-quote','convert-confirm']){
  const input=JSON.parse(readFileSync(new URL(`fixtures/${name}.json`,import.meta.url)));
  input.words.push({text:'Completed',x:.4,y:.2,width:.2,height:.015,source:'full',confidence:95});
  const order=parseOcr(input);assert.notEqual(order.status,'completed');assert.ok(validate(order).errors.length);
  assert.ok(!buttons('sample',order).inline_keyboard.flat().some(b=>b.callback_data.startsWith('save:')));
 }
 const input=receipt();input.words.find(w=>w.text==='Успешно').text='Не Успешно';
 assert.equal(parseOcr(input).status,null);
});

test('A completed one-coin conversion is not confused with a rate',()=>{
 const input=receipt();for(const w of input.words)if(w.y===.30&&w.text==='50,12345678')w.text='1';
 assert.equal(parseOcr(input).fromTotal,1);
});

test('Screenshot conversion follows confirmation, user isolation and duplicate protection',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'p2p-conversion-ocr-')),store=new Store(directory);
 t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
 const sent=[],writes=[],telegram={send:async(chat,text,markup)=>{sent.push({chat,text,markup});return {message_id:sent.length};},answer:async()=>{},download:async()=>Buffer.from('synthetic conversion receipt')};
 const bot=new Bot({cfg:{allowedIds:new Set(['42','77']),userSpreadsheets:new Map([['42','first'],['77','second']]),maxFileBytes:12000000},telegram,store,ocr:{recognize:async()=>parsed()},sheetsForUser:id=>({save:async order=>{writes.push({id,order});return {row:13};}})});
 const message={message:{from:{id:42},chat:{id:42,type:'private'},document:{file_id:'sample',file_size:10}}};
 await bot.handle(message);const draft=store.pending('42')[0];assert.equal(writes.length,0);
 assert.ok(preview(draft.order,draft.id).includes('Конвертация'));
 const click=user=>({callback_query:{id:'cb',from:{id:user},message:{chat:{id:user,type:'private'}},data:`save:${draft.id}`}});
 await bot.handle(click(77));assert.equal(writes.length,0);
 await bot.handle(click(42));assert.equal(writes.length,0);
 await bot.handle({callback_query:{id:'date',from:{id:42},message:{chat:{id:42,type:'private'}},data:`convdate:${draft.id}`}});
 await bot.handle({callback_query:{id:'confirmed',from:{id:42},message:{chat:{id:42,type:'private'}},data:`convsave:${draft.id}`}});
 assert.equal(writes.length,1);assert.equal(writes[0].id,'42');assert.equal(writes[0].order.toTotal,50.01234567);
 await bot.handle(click(42));await bot.handle(message);assert.equal(writes.length,1);
});

test('Separate English asset reading recovers a USDT label misread as Cyrillic in a conversion modal',()=>{
 const input=JSON.parse(readFileSync(new URL('fixtures/convert-modal-assets.json',import.meta.url)));
 const order=parseOcr(input);assert.equal(order.fromAsset,'USDT');assert.equal(order.fromTotal,100);assert.equal(order.toAsset,'USDC');assert.equal(order.toTotal,99.86);
 assert.equal(order.feeFrom,0);assert.equal(order.feeTo,0);
 // The underlying numeric text alone does not justify inventing the source coin.
 input.words=input.words.filter(w=>!(w.source==='full'&&w.x===.105&&w.text==='USDT'));
 assert.equal(parseOcr(input).fromAsset,null);
});

test('A footer icon read as the one-letter target label does not hide the target amount',()=>{
 const input=JSON.parse(readFileSync(new URL('fixtures/convert-confirm.json',import.meta.url)));
 input.words.push({text:'В',x:.07,y:.91,width:.02,height:.015,confidence:90,source:'full'});
 const order=parseOcr(input);assert.equal(order.fromAsset,'USDT');assert.equal(order.toAsset,'USDC');assert.ok(order.toTotal>0);
});
