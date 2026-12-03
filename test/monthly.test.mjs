import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MonthlySheets } from '../src/monthly-sheets.mjs';
import { HEADERS } from '../src/sheets.mjs';
import { JOURNAL,OPENING,OVERVIEW,MONTHLY_HEADERS,MARKER,calculateReport,MONTH_VIEW_HEADERS } from '../src/monthly-layout.mjs';
import { dateSerial,validate } from '../src/order.mjs';
import { Bot } from '../src/bot.mjs';
import { Store } from '../src/store.mjs';
const purchase=()=>({side:'buy',status:'completed',asset:'USDT',currency:'UAH',fiat:4600,price:46,nominal:100,fee:0,total:100,orderId:'20260000000000000001',createdAt:'2026-11-30 10:00:00',counterparty:'SampleSeller'});
const conversion=()=>({side:'convert',status:'completed',fromAsset:'USDT',toAsset:'USDC',fromTotal:50,toTotal:49.93,feeFrom:0,feeTo:0,fiatFee:0,orderId:'CONVERSION_001',createdAt:'2026-12-01 10:00:00'});
function column(value){return [...value].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1;}
class Book extends MonthlySheets {
 constructor(){super({sheetName:'P2P Учет',reportMonth:'2026-12'});this.writes=0;this.lose=false;
  const o=purchase(),rows=Array.from({length:30},()=>[]);rows[11]=['',...HEADERS];rows[12]=['',1,dateSerial(o.createdAt),'Покупка',o.counterparty,o.fiat,o.price,o.nominal,o.fee,o.total,o.fiat/o.total,o.orderId];
  this.tabs=new Map([['P2P Учет',{properties:{sheetId:0,title:'P2P Учет',gridProperties:{rowCount:30,columnCount:15}},rows}]]);
 }
 async api(path,options){
  if(path.startsWith('?'))return {properties:{locale:'ru_RU',timeZone:'Europe/Kiev'},sheets:[...this.tabs.values()].map(t=>({properties:t.properties}))};
  if(path.startsWith('/values/')){
   const full=decodeURIComponent(path.slice(8).split('?')[0]),m=full.match(/^'(.+)'!([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
   if(!m)throw Error('Unexpected range '+full);const tab=this.tabs.get(m[1].replaceAll("''","'"));
   return {values:Array.from({length:Number(m[5])-Number(m[3])+1},(_,index)=>Array.from({length:column(m[4])-column(m[2])+1},(_,c)=>tab.rows[Number(m[3])-1+index]?.[column(m[2])+c]??''))};
  }
  if(path!==':batchUpdate')throw Error('Unexpected API');
  this.lastRequests=JSON.parse(options.body).requests;
  for(const request of this.lastRequests){
   if(request.addSheet){const p=request.addSheet.properties;this.tabs.set(p.title,{properties:p,rows:[]});}
   if(request.appendDimension){const p=request.appendDimension,t=[...this.tabs.values()].find(x=>x.properties.sheetId===p.sheetId);t.properties.gridProperties[p.dimension==='ROWS'?'rowCount':'columnCount']+=p.length;}
   if(request.updateCells){
    const r=request.updateCells.range,t=[...this.tabs.values()].find(x=>x.properties.sheetId===r.sheetId);
    for(let i=r.startRowIndex;i<r.endRowIndex;i++)for(let c=r.startColumnIndex;c<r.endColumnIndex;c++){
     t.rows[i]??=[];const value=request.updateCells.rows[i-r.startRowIndex]?.values[c-r.startColumnIndex]?.userEnteredValue;t.rows[i][c]=value?.numberValue??value?.stringValue??'';
    }
   }
  }
  this.writes++;if(this.lose){this.lose=false;throw Error('Response lost after commit');}return {};
 }
 fillOpening(){const rows=this.tabs.get(OPENING).rows;rows[3]=['USDT',0,0];rows[4]=['USDC',0,0];}
}

test('Перенос старого журнала сохраняет архив и создаёт месяцы, общую сводку и неизвестные начальные остатки',async()=>{
 const book=new Book(),old=JSON.stringify(book.tabs.get('P2P Учет'));
 const report=await book.refresh();assert.ok(report.error.includes('начального остатка'));
 for(const title of [JOURNAL,OVERVIEW,OPENING,'2026-11','2026-12'])assert.ok(book.tabs.has(title),title);
 assert.equal(JSON.stringify(book.tabs.get('P2P Учет')),old);assert.equal(book.writes,1);
 assert.deepEqual(book.tabs.get(JOURNAL).rows[11],MONTHLY_HEADERS);
 assert.equal(book.tabs.get(OVERVIEW).rows[4][9],'');assert.equal(book.tabs.get(OPENING).rows[3][1],'');
 const choices=book.lastRequests.find(r=>r.setDataValidation)?.setDataValidation.rule.condition.values.map(v=>v.userEnteredValue);
 assert.deepEqual(choices,['Покупка','Продажа','Конвертация']);
});

test('Известные остатки дают прибыль и перенос себестоимости между ноябрём и декабрём',async()=>{
 const book=new Book();await book.refresh();book.fillOpening();
 await book.save(conversion());
 const sale={...purchase(),side:'sell',asset:'USDC',fiat:1200,price:1200/24.975,nominal:24.975,fee:.025,total:25,orderId:'20260000000000000002',createdAt:'2026-12-02 10:00:00'};
 assert.deepEqual(validate(sale).errors,[]);await book.save(sale);
 const report=await book.refresh();assert.equal(report.error,null);
 assert.deepEqual(report.months[1].opening.USDT,{quantity:'100',costUAH:'4600'});
 assert.equal(report.closing.USDT.quantity,'50');assert.equal(report.closing.USDC.quantity,'24.93');
 assert.equal(report.totals.proceedsUAH,'1200');assert.ok(Number(report.totals.realizedProfitUAH)>48);
 assert.ok(book.tabs.get('2026-12').rows[9][0].includes('100 USDT'));assert.equal(book.tabs.get(OVERVIEW).rows[4][4],'50 USDT');
 assert.deepEqual(book.tabs.get('2026-12').rows[11].slice(0,13),MONTH_VIEW_HEADERS);
 const table=book.tabs.get(JOURNAL).rows;assert.equal(table[13][2],'Конвертация');assert.equal(table[13][14],'CONVERSION_001');
});

test('Явная поправка учитывается один раз, переживает обновление и не подменяет точные начальные данные',async()=>{
 const book=new Book();await book.refresh();const opening=book.tabs.get(OPENING).rows;
 opening[7]=['Режим расчета','Расчетный'];opening[8]=['Расчетный старт USDT',.1];opening[9]=['Однократный расход, UAH',4.6];opening[10]=['Месяц расхода','2026-11'];
 const sale={...purchase(),side:'sell',fiat:4800,price:48,createdAt:'2026-12-01 11:00:00',orderId:'20260000000000000005'};
 await book.save(sale);const once=await book.refresh(),twice=await book.refresh();
 assert.equal(once.error,null);assert.equal(once.estimated,true);assert.equal(once.adjustmentUAH,'4.6');
 assert.equal(once.totals.realizedProfitUAH,twice.totals.realizedProfitUAH);
 assert.equal(once.months[0].realizedProfitUAH,'-4.6');assert.equal(once.months[1].adjustmentUAH,'0');
 assert.equal(book.tabs.get(OPENING).rows[8][1],.1);assert.equal(book.tabs.get(OPENING).rows[3][1],'');
 assert.ok((await book.summary()).includes('расчетная'));
 book.fillOpening();const exact=await book.refresh();assert.equal(exact.estimated,false);assert.equal(exact.totals.realizedProfitUAH,'200');
});

test('Расчетный режим покрывает только выбранный старт и сохраняет запрет дальнейшего недостатка монет',()=>{
 const sale={...purchase(),side:'sell',total:100.2,nominal:100.2,fiat:4809.6,price:48,createdAt:'2026-12-01 11:00:00',orderId:'20260000000000000005'};
 const report=calculateReport([purchase(),sale],null,'2026-12',{quantityUSDT:.1,expenseUAH:4.6,month:'2026-11'});
 assert.ok(report.error.includes('Недостаточен'));assert.equal(report.totals.realizedProfitUAH,null);
});

test('Переоформление выполняется один раз; повторное обновление не множит правила и не портит архив',async()=>{
 const book=new Book(),archive=JSON.stringify(book.tabs.get('P2P Учет'));await book.refresh();
 assert.ok(book.lastRequests.some(r=>r.unmergeCells));assert.ok(book.lastRequests.some(r=>r.addConditionalFormatRule));
 await book.refresh();assert.ok(!book.lastRequests.some(r=>r.unmergeCells));assert.ok(!book.lastRequests.some(r=>r.addConditionalFormatRule));
 assert.equal(JSON.stringify(book.tabs.get('P2P Учет')),archive);
 for(const request of book.lastRequests){assert.equal(Object.keys(request).length,1);if(request.updateCells){const u=request.updateCells;assert.equal(u.rows.length,u.range.endRowIndex-u.range.startRowIndex);for(const row of u.rows)assert.equal(row.values.length,u.range.endColumnIndex-u.range.startColumnIndex);}}
});

test('Потерянный ответ записи и повторный ID не создают вторую операцию',async()=>{
 const book=new Book();book.lose=true;await assert.rejects(book.save(conversion()),/Response lost/);
 const result=await book.save(conversion());assert.equal(result.existing,true);
 const rows=book.tabs.get(JOURNAL).rows.filter(r=>r[14]==='CONVERSION_001');assert.equal(rows.length,1);
});

test('Ручные изменения исходного журнала перечитываются, а конфликт имени чужого листа не перезаписывается',async()=>{
 const book=new Book();await book.refresh();book.fillOpening();book.tabs.get(JOURNAL).rows[12][7]=4700;
 // Changing only fiat makes the printed price inconsistent; fail visibly rather than changing reports silently.
 await assert.rejects(book.refresh(),/fiat \/ price/);
 const other=new Book();other.tabs.set('2026-12',{properties:{sheetId:9,title:'2026-12',gridProperties:{rowCount:30,columnCount:21}},rows:[['My data']]});
 await assert.rejects(other.refresh(),/другой структурой/);assert.equal(other.writes,0);assert.equal(other.tabs.get('2026-12').rows[0][0],'My data');
});

test('Пустой начальный остаток не превращается в нулевую себестоимость и выдуманную прибыль',async()=>{
 const book=new Book();await book.save(conversion());const text=await book.summary();
 assert.ok(text.includes('нужна сверка'));assert.ok(!text.includes('Прибыль: 0'));assert.ok(text.includes('Конвертаций: 1'));
});

test('Конвертация в боте вводится как выполненная операция, а запись требует отдельной кнопки',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'p2p-monthly-')),store=new Store(dir);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const sheet=new Book(),sent=[],telegram={send:async(chat,text,markup)=>{sent.push({chat,text,markup});return {message_id:sent.length};},answer:async()=>{}};
 const bot=new Bot({cfg:{allowedIds:new Set(['42']),spreadsheetId:'test'},telegram,sheets:sheet,store});
 await bot.handle({message:{from:{id:42},chat:{id:42,type:'private'},text:'/convert'}});
 const draft=store.pending('42')[0];
 await bot.handle({callback_query:{id:'direction',from:{id:42},message:{chat:{id:42,type:'private'}},data:`direction:USDT:${draft.id}`}});
 for(const text of ['50','49,93','0','0','0','2026-12-01 10:00:00','CONVERSION_001']){
  const messageId=sent.length;
  await bot.handle({message:{from:{id:42},chat:{id:42,type:'private'},reply_to_message:{message_id:messageId},text}});
 }
 assert.equal(sheet.writes,0);assert.ok(sent.at(-1).markup.inline_keyboard.flat().some(b=>b.callback_data===`save:${draft.id}`));
 await bot.handle({callback_query:{id:'cb',from:{id:42},message:{chat:{id:42,type:'private'}},data:`save:${draft.id}`}});
 assert.equal(store.draft(draft.id,'42').status,'saved');assert.equal(sheet.tabs.get(JOURNAL).rows[13][2],'Конвертация');
});

test('Другой пользователь не может выбрать направление конвертации; неверный ввод не завершает шаг',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'p2p-wizard-')),store=new Store(dir);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const sent=[],telegram={send:async(chat,text,markup)=>{sent.push({text,markup});return {message_id:sent.length};},answer:async()=>{}};
 const bot=new Bot({cfg:{allowedIds:new Set(['42','77']),spreadsheetId:'test'},telegram,sheets:new Book(),store});
 await bot.handle({message:{from:{id:42},chat:{id:42,type:'private'},text:'/convert'}});const draft=store.pending('42')[0];
 await bot.handle({callback_query:{id:'bad',from:{id:77},message:{chat:{id:77,type:'private'}},data:`direction:USDT:${draft.id}`}});
 assert.equal(store.draft(draft.id,'42').order.fromAsset,undefined);
 await bot.handle({callback_query:{id:'ok',from:{id:42},message:{chat:{id:42,type:'private'}},data:`direction:USDC:${draft.id}`}});
 const messageId=sent.length;await bot.handle({message:{from:{id:42},chat:{id:42,type:'private'},reply_to_message:{message_id:messageId},text:'не знаю'}});
 assert.equal(JSON.parse(store.get('convert:42')).index,0);assert.equal(store.draft(draft.id,'42').order.fromTotal,undefined);
 await bot.handle({message:{from:{id:42},chat:{id:42,type:'private'},text:'/cancel'}});assert.equal(store.get('convert:42'),'');
});

test('После добавления старой операции повтор скриншота показывает актуальную строку без новой записи',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'p2p-locate-')),store=new Store(dir);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const sheet=new Book(),sent=[],order={...purchase(),orderId:'20260000000000000003',createdAt:'2026-12-03 10:00:00'};
 const telegram={send:async(chat,text)=>{sent.push(text);return {message_id:sent.length};},answer:async()=>{},download:async()=>Buffer.from('same-image')};
 const bot=new Bot({cfg:{allowedIds:new Set(['42']),spreadsheetId:'test',maxFileBytes:12000000},telegram,sheets:sheet,store,ocr:{recognize:async()=>order}});
 const message={message:{from:{id:42},chat:{id:42,type:'private'},document:{file_id:'image',file_size:10}}};
 await bot.handle(message);const draft=store.pending('42')[0];
 await bot.handle({callback_query:{id:'save',from:{id:42},message:{chat:{id:42,type:'private'}},data:`save:${draft.id}`}});
 assert.equal(store.draft(draft.id,'42').row,14);
 await sheet.save({...purchase(),orderId:'20260000000000000002',createdAt:'2026-12-01 10:00:00'});
 const writes=sheet.writes;await bot.handle(message);assert.ok(sent.at(-1).includes('строка 15'));assert.equal(sheet.writes,writes);
});
