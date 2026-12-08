import { randomBytes, createHash } from 'node:crypto';
import { preview, validate, applyEdit, fieldsFor, number, validDate } from './order.mjs';
import {prepareConversionReview,parseConversionDate,internalConversionId} from './conversion-review.mjs';
const conversionSteps=['fromTotal','toTotal','feeFrom','feeTo','fiatFee','createdAt','orderId'];

export function buttons(id, order) {
  if(order.side==='convert'&&order.reviewRequired){
    const rows=[];
    if(!order.dateConfirmed)rows.push([{text:'Да, всё правильно',callback_data:`convdate:${id}`}],[{text:'Нет, изменить дату',callback_data:`convdateedit:${id}`}]);
    else{
      if(!validate({...order,status:'completed',userConfirmed:true}).errors.length)rows.push([{text:'✅ Обмен выполнен — записать',callback_data:`convsave:${id}`}]);
      rows.push([{text:'Изменить дату',callback_data:`convdateedit:${id}`}]);
    }
    rows.push([{text:'✏ Исправить суммы',callback_data:`edit:${id}`},{text:'Отмена',callback_data:`cancel:${id}`}]);
    return {inline_keyboard:rows};
  }
  if (order.captureKind === 'quote') return { inline_keyboard: [[{text:'Отмена',callback_data:`cancel:${id}`}]] };
  const rows = [];
  if (!validate(order).errors.length) rows.push([{ text: '✅ Записать в таблицу', callback_data: `save:${id}` }]);
  rows.push([{ text: '✏ Исправить', callback_data: `edit:${id}` }, { text: 'Отмена', callback_data: `cancel:${id}` }]);
  return { inline_keyboard: rows };
}

export class Bot {
  constructor({ cfg, telegram, sheets, sheetsForUser, store, ocr, now=()=>new Date() }) { Object.assign(this, { cfg, telegram, sheets, sheetsForUser, store, ocr, now }); }
  sheetId(userId) { return this.cfg.userSpreadsheets?.get(String(userId)) ?? this.cfg.spreadsheetId; }
  personalSheets(userId) { return this.sheetsForUser ? this.sheetsForUser(String(userId)) : this.sheets; }
  async show(draft) {
    if(draft.order.side==='convert'&&!draft.hash.startsWith('manual-')&&!draft.order.reviewRequired){
      draft.order=prepareConversionReview(draft.order,{hash:draft.hash,userId:draft.userId,now:this.now()});
      await this.store.edit(draft.id,draft.userId,draft.order);
    }
    return this.telegram.send(draft.chatId, preview(draft.order, draft.id), buttons(draft.id, draft.order));
  }
  async conversionDatePrompt(draft){
    const prompt=await this.telegram.send(draft.chatId,'Укажи дату конвертации: ДД.ММ.ГГГГ. Например: 09.12.2026. Можно добавить время: 09.12.2026 16:55. Пришли только дату или дату с временем.',{force_reply:true,selective:true});
    await this.store.set(`conversion-date:${draft.userId}`,JSON.stringify({id:draft.id,messageId:prompt.message_id}));
  }
  async savedMessage(draft){
    const client=this.personalSheets(draft.userId);
    if(client.locate){
      try{const actual=await client.locate(draft.order);if(actual)return `Этот ордер уже обработан. Лист «${actual.sheetName}», строка ${actual.row}.`;}catch{}
      return `Этот ордер был обработан ранее. Проверь журнал и архив; сохранённый номер строки — ${draft.row}.`;
    }
    return `Этот скриншот уже обработан. Строка ${draft.row}.`;
  }
  async editPrompt(draft) {
    const example=draft.order.side==='convert'?'fromTotal=100\ntoTotal=99.86\nfeeFrom=0\nfeeTo=0\nfiatFee=0\norderId=ID_из_истории\ncreatedAt=2026-12-03 12:00:00':'fiat=660\nnominal=14.32\nfee=0.07\ntotal=14.25\nfiatFee=0';
    const instruction=draft.order.side==='convert'?'Укажи данные уже выполненной конвертации. fromTotal — всё списание с комиссией; toTotal — сколько пришло после комиссии.':'Ответь исправленными полями, каждое с новой строки.';
    const prompt=await this.telegram.send(draft.chatId,`${instruction}\nНапример:\n${example}\n\nПоля: ${fieldsFor(draft.order).join(', ')}\nside: buy/sell/convert. Монеты: USDT/USDC. Отмена: /cancel`,{force_reply:true,selective:true});
    await this.store.set(`edit:${draft.userId}`,JSON.stringify({id:draft.id,messageId:prompt.message_id}));
  }
  async conversionPrompt(draft,index){
    const o=draft.order,prompts={
      fromTotal:`Сколько ${o.fromAsset} всего списалось с баланса? Укажи итог с учётом комиссии.`,
      toTotal:`Сколько ${o.toAsset} реально пришло на баланс после комиссии?`,
      feeFrom:`Комиссия в ${o.fromAsset}: сколько? Если её не было — 0. Эта сумма уже включена в списание и повторно не вычитается.`,
      feeTo:`Комиссия в ${o.toAsset}: сколько? Если её не было — 0. Полученная сумма уже должна быть за вычетом этой комиссии.`,
      fiatFee:'Были дополнительные расходы в гривнах? Введи сумму или 0.',
      createdAt:'Укажи время выполненной конвертации из истории Binance. Формат: 2026-12-03 12:30:00.',
      orderId:'Если есть ID конвертации — пришли его. Если ID нет, отправь прочерк: -',
    };
    const prompt=await this.telegram.send(draft.chatId,prompts[conversionSteps[index]],{force_reply:true,selective:true});
    await this.store.set(`convert:${draft.userId}`,JSON.stringify({id:draft.id,index,messageId:prompt.message_id}));
  }
  async conversionReply(draft,session,text){
    const key=conversionSteps[session.index],order={...draft.order};
    let value=text.trim();
    if(key==='createdAt'){
      if(!validDate(value)){await this.telegram.send(draft.chatId,'Не получилось прочитать дату и время. Нужны год, месяц, день и время с секундами.');await this.conversionPrompt(draft,session.index);return;}
    }else if(key==='orderId'){
      if(value==='-'||value==='—')value=internalConversionId(draft.hash,draft.userId);
      if(!/^[A-Za-z0-9_-]{6,100}$/.test(value)){await this.telegram.send(draft.chatId,'Нужен ID из истории конвертаций, без пробелов.');await this.conversionPrompt(draft,session.index);return;}
    }else{
      if(/[.,]\d{9,}/.test(value)){await this.telegram.send(draft.chatId,'Допустимо до 8 знаков после запятой.');await this.conversionPrompt(draft,session.index);return;}
      value=number(value);
      if(value==null||value<0||(['fromTotal','toTotal'].includes(key)&&value===0)){
        await this.telegram.send(draft.chatId,'Укажи число. Можно использовать точку или запятую.');await this.conversionPrompt(draft,session.index);return;
      }
    }
    order[key]=value;await this.store.edit(draft.id,draft.userId,order);
    if(session.index+1<conversionSteps.length)await this.conversionPrompt({...draft,order},session.index+1);
    else{await this.store.set(`convert:${draft.userId}`,'');await this.show({...draft,order});}
  }
  authorized(user, chat) { return user && this.cfg.allowedIds.has(String(user.id)) && chat?.type === 'private'; }
  async handle(update) {
    if (update.callback_query) return this.callback(update.callback_query);
    const m = update.message;
    if (!m?.from || !m.chat) return;
    const userId = String(m.from.id), chatId = String(m.chat.id), command = m.text?.trim().split(/\s/)[0]?.split('@')[0];
    if (command === '/id') {
      if (m.chat.type === 'private') await this.telegram.send(chatId, `Твой Telegram ID: ${userId}`);
      return;
    }
    if (!this.authorized(m.from, m.chat)) {
      if (m.chat.type === 'private') await this.telegram.send(chatId, `Твой доступ ещё не подключён. Telegram ID: ${userId}. Передай его администратору вместе со ссылкой на свою таблицу.`);
      return;
    }
    if (['/start', '/help'].includes(command)) {
      await this.telegram.send(chatId, 'Отправь скриншот Binance P2P ордера USDT/UAH, USDC/UAH или конвертации USDT ↔ USDC. Лучше как файл без сжатия. Для конвертации нужен скрин с открытым окном «Подтвердить ордер», где видны обе монеты, обе суммы и комиссия. Биржевой ID не нужен: я предложу дату по Киеву, ты подтвердишь или изменишь её, затем проверишь суммы и подтвердишь выполненный обмен.\n\n/convert — подсказка и ручной ввод конвертации\n/table — твоя таблица\n/pending — твои незаписанные операции\n/stats — общая статистика\n/refresh — обновить месяцы после ручных изменений\n/id — твой ID\n/cancel — выйти из режима исправления\n\nПокупка: nominal − fee = total. Продажа: nominal + fee = total.'); return;
    }
    if (command === '/cancel') { await this.store.set(`edit:${userId}`, '');await this.store.set(`convert:${userId}`,'');await this.store.set(`conversion-date:${userId}`,''); await this.telegram.send(chatId, 'Ввод данных закрыт.'); return; }
    if (command === '/table') { try{const client=this.personalSheets(userId),url=client.tableUrl?await client.tableUrl():`https://docs.google.com/spreadsheets/d/${this.sheetId(userId)}/edit`;await this.telegram.send(chatId,`Твоя таблица: ${url}`);}catch(error){await this.telegram.send(chatId,error.message);}return; }
    if (command === '/stats') { try { await this.telegram.send(chatId, await this.personalSheets(userId).summary()); } catch (e) { await this.telegram.send(chatId, e.message); } return; }
    if (command === '/refresh') { try { const report=await this.personalSheets(userId).refresh();await this.telegram.send(chatId,report.error?`Листы обновлены. ${report.error}`:'Месяцы, остатки и общая статистика обновлены.'); } catch(e){await this.telegram.send(chatId,e.message);}return; }
    if (command === '/convert') {
      const draft={id:randomBytes(6).toString('hex'),userId,chatId,hash:`manual-${randomBytes(12).toString('hex')}`,spreadsheetId:this.sheetId(userId),order:{side:'convert',status:'completed',feeFrom:0,feeTo:0,fiatFee:0}};
      await this.store.create(draft);await this.store.set(`edit:${userId}`,'');await this.store.set(`convert:${userId}`,'');
      await this.telegram.send(chatId,'Пришли полный скриншот с открытым окном «Подтвердить ордер»: обе монеты, обе суммы и строка комиссии. Отправляй как файл без сжатия. Биржевой ID не нужен. Я спрошу дату и покажу суммы. Нажимай подтверждение записи только после выполненного обмена.\n\nЕсли удобнее ввести вручную, выбери направление:',{inline_keyboard:[[{text:'USDT → USDC',callback_data:`direction:USDT:${draft.id}`},{text:'USDC → USDT',callback_data:`direction:USDC:${draft.id}`}]]});return;
    }
    if (command === '/pending') {
      const drafts = this.store.pending(userId);
      if (!drafts.length) await this.telegram.send(chatId, 'Нет ордеров, ожидающих подтверждения.');
      for (const draft of drafts) await this.show(draft);
      return;
    }
    const dateSession=this.store.get(`conversion-date:${userId}`);
    if(dateSession&&m.text){
      const session=JSON.parse(dateSession),draft=this.store.draft(session.id,userId);
      if(m.reply_to_message?.message_id===session.messageId){
        if(!draft||draft.status!=='pending'){await this.store.set(`conversion-date:${userId}`,'');await this.telegram.send(chatId,'Эта конвертация уже закрыта.');return;}
        const createdAt=parseConversionDate(m.text,draft.order.createdAt);
        if(!createdAt){await this.telegram.send(chatId,'Не получилось прочитать дату. Например: 09.12.2026 или 09.12.2026 16:55.');await this.conversionDatePrompt(draft);return;}
        draft.order={...draft.order,createdAt,dateConfirmed:true,userConfirmed:false,timeSource:/\d{2}:\d{2}/.test(m.text)?'manual':draft.order.timeSource};
        await this.store.edit(draft.id,userId,draft.order);await this.store.set(`conversion-date:${userId}`,'');await this.show(draft);return;
      }
    }
    const wizard=this.store.get(`convert:${userId}`);
    if(wizard&&m.text){
      const session=JSON.parse(wizard),draft=this.store.draft(session.id,userId);
      if(draft?.status==='pending'&&m.reply_to_message?.message_id===session.messageId){await this.conversionReply(draft,session,m.text);return;}
    }
    const editMatch = m.text?.match(/^\/edit(?:@\w+)?\s+([a-f0-9]{12})\s+/i);
    const editSession = this.store.get(`edit:${userId}`);
    const session = editSession ? JSON.parse(editSession) : null;
    if (editMatch || (m.text && session && m.reply_to_message?.message_id === session.messageId)) {
      const id = editMatch?.[1] ?? session.id, draft = this.store.draft(id, userId);
      if (!draft || draft.status !== 'pending') { await this.telegram.send(chatId, 'Этот ордер уже закрыт.'); return; }
      try {
        let order = applyEdit(draft.order, m.text);
        if(draft.order.reviewRequired)order={...order,userConfirmed:false,dateConfirmed:order.createdAt===draft.order.createdAt&&draft.order.dateConfirmed};
        await this.store.edit(id, userId, order); await this.store.set(`edit:${userId}`, '');
        await this.show({ ...draft, order });
      } catch (e) { await this.telegram.send(chatId, e.message); }
      return;
    }
    const file = m.document ?? m.photo?.at(-1);
    if (!file) { await this.telegram.send(chatId, 'Пришли скриншот как фото или PNG/JPEG-файл. Команды: /help, /pending.'); return; }
    if (file.file_size > this.cfg.maxFileBytes) { await this.telegram.send(chatId, 'Размер скриншота должен быть до 12 МБ.'); return; }
    await this.telegram.send(chatId, 'Распознаю скриншот…');
    let draft;
    try {
      const buffer = await this.telegram.download(file.file_id);
      const hash = createHash('sha256').update(buffer).digest('hex');
      const previous = this.store.byHash(hash, userId);
      if (previous && (!previous.spreadsheetId || previous.spreadsheetId === this.sheetId(userId))) {
        if (previous.status === 'saved') await this.telegram.send(chatId, await this.savedMessage(previous));
        else {
          const retryOrder=previous.order.reviewRequired?{...previous.order,status:'completed',dateConfirmed:true,userConfirmed:true}:previous.order;
          if (validate(retryOrder).errors.length) {
            let order = await this.ocr.recognize(buffer);
            if(order.side==='convert'&&previous.order.reviewRequired){
              order=prepareConversionReview(order,{hash,userId,now:this.now()});
              order={...order,orderId:previous.order.orderId,internalId:previous.order.internalId,userConfirmed:false};
              if(validDate(previous.order.createdAt))Object.assign(order,{createdAt:previous.order.createdAt,timeSource:previous.order.timeSource,dateConfirmed:previous.order.dateConfirmed});
            }
            await this.store.edit(previous.id, userId, order);
            previous.order = order;
          }
          await this.show(previous);
        }
        return;
      }
      const order = await this.ocr.recognize(buffer);
      draft = { id: randomBytes(6).toString('hex'), userId, chatId, hash, order, spreadsheetId: this.sheetId(userId) };
      await this.store.create(draft);
    } catch (e) {
      // Never log OCR text, Telegram URLs, keys or financial records.
      await this.telegram.send(chatId, `Не удалось разобрать скриншот. Отправь полный оригинал без обрезки. ${e.message}`);
      return;
    }
    await this.show(draft);
  }
  async callback(query) {
    const chat = query.message?.chat, userId = String(query.from?.id);
    if (!this.authorized(query.from, chat)) { await this.telegram.answer(query.id, 'Нет доступа.'); return; }
    const direction=query.data?.match(/^direction:(USDT|USDC):([a-f0-9]{12})$/);
    if(direction){
      await this.telegram.answer(query.id).catch(()=>{});
      const draft=this.store.draft(direction[2],userId);
      if(!draft||draft.status!=='pending'||draft.chatId!==String(chat.id))return;
      if(draft.order.fromAsset){await this.telegram.send(chat.id,'Направление уже выбрано. Для исправления открой /pending.');return;}
      const order={...draft.order,fromAsset:direction[1],toAsset:direction[1]==='USDT'?'USDC':'USDT'};
      await this.store.edit(draft.id,userId,order);await this.conversionPrompt({...draft,order},0);return;
    }
    const match = query.data?.match(/^(save|edit|cancel|convdate|convdateedit|convsave):([a-f0-9]{12})$/);
    if (!match) { await this.telegram.answer(query.id); return; }
    const [, action, id] = match, draft = this.store.draft(id, userId);
    // A stale callback acknowledgement must never prevent reconciliation of a saved write.
    await this.telegram.answer(query.id).catch(() => {});
    if (!draft || draft.chatId !== String(chat.id)) { await this.telegram.send(chat.id, 'Ордер не найден.'); return; }
    if (draft.status !== 'pending') { await this.telegram.send(chat.id, draft.status === 'saved' ? await this.savedMessage(draft) : 'Ордер отменён.'); return; }
    if (action === 'cancel') { await this.store.finish(id, userId, 'cancelled'); await this.telegram.send(chat.id, 'Ордер отменён.'); return; }
    if (action === 'edit') {
      await this.editPrompt(draft);return;
    }
    if(['convdate','convdateedit','convsave'].includes(action)){
      if(!draft.order.reviewRequired){await this.show(draft);return;}
      if(action==='convdateedit'){
        draft.order={...draft.order,dateConfirmed:false,userConfirmed:false};
        await this.store.edit(id,userId,draft.order);await this.conversionDatePrompt(draft);return;
      }
      if(action==='convdate'){
        draft.order={...draft.order,dateConfirmed:true,userConfirmed:false};
        await this.store.edit(id,userId,draft.order);await this.show(draft);return;
      }
      if(!draft.order.dateConfirmed){await this.show(draft);return;}
      const confirmed={...draft.order,status:'completed',userConfirmed:true};
      if(validate(confirmed).errors.length){await this.show(draft);return;}
      await this.store.edit(id,userId,confirmed);draft.order=confirmed;
    }
    if(action==='save'&&draft.order.reviewRequired&&!draft.order.userConfirmed){await this.show(draft);return;}
    const check = validate(draft.order);
    if (check.errors.length) { await this.show(draft); return; }
    if (draft.spreadsheetId && draft.spreadsheetId !== this.sheetId(userId)) {
      await this.telegram.send(chat.id, 'Твоя подключённая таблица изменилась. Отмени этот черновик и отправь скриншот заново для записи в новую таблицу.'); return;
    }
    let result;
    try { result = await this.personalSheets(userId).save(draft.order); }
    catch (e) {
      await this.telegram.send(chat.id, `Запись пока не подтверждена: ${e.message}\nОрдер сохранён локально. Можно повторить подтверждение; перед записью я снова проверю номер ордера.`, buttons(id, draft.order)); return;
    }
    if (result.existing && result.by === 'fingerprint') {
      await this.telegram.send(chat.id, `В строке ${result.row} уже есть сделка с теми же датой, типом, суммой и курсом. Проверь её вручную: новый ордер не добавлен.`, buttons(id, draft.order)); return;
    }
    await this.store.finish(id, userId, 'saved', result.row);
    const sheet=result.sheetName?` Лист «${result.sheetName}».`:'';
    await this.telegram.send(chat.id, (result.existing ? `Ордер уже есть в таблице, строка ${result.row}. Повтор не добавлен.` : `✅ Ордер записан в строку ${result.row}.`)+sheet);
  }
}
