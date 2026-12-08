import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Bot} from '../src/bot.mjs';
import {Store} from '../src/store.mjs';
import {validate} from '../src/order.mjs';
import {kyivTimestamp,prepareConversionReview,parseConversionDate,internalConversionId} from '../src/conversion-review.mjs';
const quote=()=>({side:'convert',status:null,fromAsset:'USDT',fromTotal:100,toAsset:'USDC',toTotal:99.86,feeFrom:null,feeTo:null,fiatFee:0,createdAt:null,orderId:null,captureKind:'quote',captureTime:'16:55:00'});
function context(t){
 const dir=mkdtempSync(join(tmpdir(),'p2p-date-review-')),sent=[],writes=[];let store=new Store(dir);
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const telegram={send:async(chat,text,markup)=>{sent.push({chat,text,markup});return {message_id:sent.length};},answer:async()=>{},download:async()=>Buffer.from('same synthetic quote')};
 let clock=new Date('2026-12-09T19:00:00Z'),calls=0;
 const bot=new Bot({cfg:{allowedIds:new Set(['42','77']),maxFileBytes:12000000,userSpreadsheets:new Map([['42','one'],['77','two']])},telegram,store,now:()=>clock,ocr:{recognize:async()=>{calls++;return quote();}},sheetsForUser:id=>({save:async order=>{writes.push({id,order});return {row:13};}})});
 const image=(id=42)=>({message:{from:{id},chat:{id,type:'private'},document:{file_id:'sample',file_size:20}}});
 const click=(draft,action,user=42)=>({callback_query:{id:'cb',from:{id:user},message:{chat:{id:user,type:'private'}},data:`${action}:${draft.id}`}});
 const reply=(text,messageId=sent.length)=>({message:{from:{id:42},chat:{id:42,type:'private'},reply_to_message:{message_id:messageId},text}});
 return {get store(){return store;},sent,writes,bot,image,click,reply,get calls(){return calls;},nextDay(){clock=new Date('2026-12-10T19:00:00Z');},reopen(){store.close();store=new Store(dir);bot.store=store;}};
}

test('Today uses Kyiv time in winter and summer, independently of UTC server timezone',()=>{
 assert.equal(kyivTimestamp(new Date('2026-12-08T23:30:00Z')),'2026-12-09 01:30:00');
 assert.equal(kyivTimestamp(new Date('2026-07-01T22:30:00Z')),'2026-07-02 01:30:00');
 const o=prepareConversionReview(quote(),{hash:'sample',userId:'42',now:new Date('2026-12-08T23:30:00Z')});
 assert.equal(o.createdAt,'2026-12-09 16:55:00');assert.equal(o.timeSource,'capture');assert.equal(o.internalId,true);
 assert.ok(validate(o).errors.length);assert.equal(o.feesUnspecified,true);
 assert.equal(internalConversionId('sample','42'),o.orderId);assert.notEqual(internalConversionId('sample','77'),o.orderId);
});

test('Date editing accepts dotted and ISO dates, optional time, and rejects impossible calendar values',()=>{
 for(const [input,expected]of [['01.12.2026','2026-12-01 16:55:00'],['2026-12-01','2026-12-01 16:55:00'],['01.12.2026 10:11','2026-12-01 10:11:00'],['2026-12-01 10:11:12','2026-12-01 10:11:12']])assert.equal(parseConversionDate(input,'2026-12-09 16:55:00'),expected);
 for(const input of ['31.02.2026','09.12.2026 24:00','wrong','9.12.2026'])assert.equal(parseConversionDate(input,'2026-12-09 16:55:00'),null);
});

test('Screenshot without exchange ID requires date confirmation and a separate completion/save button',async t=>{
 const c=context(t);await c.bot.handle(c.image());const draft=c.store.pending('42')[0];
 assert.match(c.sent.at(-1).text,/09\.12\.2026/);assert.ok(c.sent.at(-1).markup.inline_keyboard.flat().some(b=>b.text==='Да, всё правильно'));
 assert.match(draft.order.orderId,/^BOTCONV_/);assert.equal(c.writes.length,0);
 await c.bot.handle(c.click(draft,'save'));await c.bot.handle(c.click(draft,'convsave'));assert.equal(c.writes.length,0);
 await c.bot.handle(c.click(draft,'convdate'));assert.equal(c.writes.length,0);
 assert.ok(c.sent.at(-1).markup.inline_keyboard.flat().some(b=>b.callback_data===`convsave:${draft.id}`));
 await c.bot.handle(c.click(draft,'save'));assert.equal(c.writes.length,0);
 await c.bot.handle(c.click(draft,'convsave'));assert.equal(c.writes.length,1);assert.equal(c.writes[0].order.status,'completed');
 assert.equal(c.writes[0].order.fromTotal,100);assert.equal(c.writes[0].order.toTotal,99.86);assert.deepEqual(validate(c.writes[0].order).errors,[]);
 await c.bot.handle(c.click(draft,'convsave'));await c.bot.handle(c.image());assert.equal(c.writes.length,1);
});

test('Custom date survives re-sending the image and editing invalidates stale save buttons',async t=>{
 const c=context(t);await c.bot.handle(c.image());const draft=c.store.pending('42')[0];
 await c.bot.handle(c.click(draft,'convdate'));await c.bot.handle(c.click(draft,'convdateedit'));
 await c.bot.handle(c.click(draft,'convsave'));assert.equal(c.writes.length,0);
 const session=JSON.parse(c.store.get('conversion-date:42'));
 await c.bot.handle(c.reply('31.02.2026',session.messageId));assert.equal(c.writes.length,0);
 await c.bot.handle(c.reply('01.12.2026 15:40'));assert.equal(c.store.draft(draft.id,'42').order.createdAt,'2026-12-01 15:40:00');
 c.nextDay();await c.bot.handle(c.image());assert.equal(c.calls,1);assert.equal(c.store.draft(draft.id,'42').order.createdAt,'2026-12-01 15:40:00');
 await c.bot.handle(c.click(draft,'convsave'));assert.equal(c.writes[0].order.createdAt,'2026-12-01 15:40:00');
});

test('Another user cannot accept the date or completion; cancelled drafts cannot be saved',async t=>{
 const c=context(t);await c.bot.handle(c.image());const draft=c.store.pending('42')[0];
 for(const action of ['convdate','convdateedit','convsave'])await c.bot.handle(c.click(draft,action,77));
 assert.equal(c.store.draft(draft.id,'42').order.dateConfirmed,false);assert.equal(c.writes.length,0);
 await c.bot.handle(c.click(draft,'cancel'));await c.bot.handle(c.click(draft,'convdate'));await c.bot.handle(c.click(draft,'convsave'));assert.equal(c.writes.length,0);
});

test('Printed receipt ID/time remain unchanged and prepared review is not re-dated',()=>{
 const input={...quote(),captureKind:'conversion',status:'completed',orderId:'20260000000000001234',createdAt:'2026-12-01 12:30:00',feeFrom:0,feeTo:0};
 const prepared=prepareConversionReview(input,{hash:'sample',userId:'42'});
 assert.equal(prepared.orderId,input.orderId);assert.equal(prepared.createdAt,input.createdAt);assert.equal(prepared.internalId,false);
 assert.deepEqual(prepareConversionReview(prepared,{hash:'sample',userId:'42',now:new Date('2027-01-01')}),prepared);
});

test('Date correction session, chosen proposal and internal ID survive restart after midnight',async t=>{
 const c=context(t);await c.bot.handle(c.image());const draft=c.store.pending('42')[0];
 await c.bot.handle(c.click(draft,'convdateedit'));const session=JSON.parse(c.store.get('conversion-date:42'));
 c.nextDay();c.reopen();
 assert.equal(c.store.draft(draft.id,'42').order.createdAt,draft.order.createdAt);assert.equal(c.store.draft(draft.id,'42').order.orderId,draft.order.orderId);
 await c.bot.handle(c.reply('08.12.2026',session.messageId));
 await c.bot.handle(c.click(draft,'convsave'));assert.equal(c.writes.length,1);assert.equal(c.writes[0].order.createdAt,'2026-12-08 16:55:00');
});

test('Manual conversion also accepts a dash in place of an exchange ID',async t=>{
 const c=context(t);await c.bot.handle({message:{from:{id:42},chat:{id:42,type:'private'},text:'/convert'}});
 const draft=c.store.pending('42')[0];
 await c.bot.handle({callback_query:{id:'direction',from:{id:42},message:{chat:{id:42,type:'private'}},data:`direction:USDT:${draft.id}`}});
 for(const text of ['100','99.86','0','0','0','2026-12-09 16:55:00','-'])await c.bot.handle(c.reply(text));
 const order=c.store.draft(draft.id,'42').order;assert.match(order.orderId,/^BOTCONV_/);assert.deepEqual(validate(order).errors,[]);
 await c.bot.handle(c.click(draft,'save'));assert.equal(c.writes.length,1);
});

test('Re-sending a broken conversion re-runs OCR and keeps the chosen date and internal ID',async t=>{
 const c=context(t);let calls=0;
 c.bot.ocr.recognize=async()=>++calls===1?{...quote(),fromAsset:null,fromTotal:null}:quote();
 await c.bot.handle(c.image());const draft=c.store.pending('42')[0];
 assert.ok(!c.sent.at(-1).text.includes('0 null'));
 await c.bot.handle(c.click(draft,'convdateedit'));await c.bot.handle(c.reply('01.12.2026 15:40'));
 assert.ok(c.sent.at(-1).text.includes('Не все данные прочитаны'));
 assert.ok(!c.sent.at(-1).text.includes('Нажми «Обмен выполнен'));
 c.nextDay();await c.bot.handle(c.image());const repaired=c.store.draft(draft.id,'42');
 assert.equal(calls,2);assert.equal(c.store.pending('42').length,1);assert.equal(repaired.order.orderId,draft.order.orderId);
 assert.equal(repaired.order.createdAt,'2026-12-01 15:40:00');assert.equal(repaired.order.dateConfirmed,true);assert.equal(repaired.order.userConfirmed,false);
 assert.equal(repaired.order.fromAsset,'USDT');assert.equal(repaired.order.fromTotal,100);
 await c.bot.handle(c.click(draft,'convsave'));assert.equal(c.writes.length,1);
});
