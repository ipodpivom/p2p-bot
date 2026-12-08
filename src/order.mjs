export const ASSETS = ['USDT', 'USDC'];
export const FIELDS = ['asset', 'side', 'fiat', 'price', 'nominal', 'fee', 'total', 'orderId', 'createdAt', 'counterparty'];
export const CONVERSION_FIELDS = ['side', 'fromAsset', 'fromTotal', 'toAsset', 'toTotal', 'feeFrom', 'feeTo', 'fiatFee', 'orderId', 'createdAt'];
export const fieldsFor = order => order.side === 'convert' ? CONVERSION_FIELDS : [...FIELDS, 'fiatFee'];
const editable = new Set([...FIELDS, ...CONVERSION_FIELDS]);
export const round = (n, places = 8) => Math.round((n + Number.EPSILON) * 10 ** places) / 10 ** places;

export function number(text) {
  const clean = String(text ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return /^[-+]?\d+(?:\.\d+)?$/.test(clean) ? Number(clean) : null;
}

export function validDate(text) {
  if (!/^20\d{2}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text ?? '')) return false;
  const date = new Date(text.replace(' ', 'T') + 'Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 19).replace('T', ' ') === text;
}

// Keep the wall-clock date printed by Binance. No implicit server timezone conversion.
export function dateSerial(text) {
  if (!validDate(text)) throw new Error('Неверная дата ордера.');
  return Date.parse(text.replace(' ', 'T') + 'Z') / 86400000 + 25569;
}

export function validate(order) {
  const errors = [], warnings = [];
  if (order.side === 'convert') {
    if (order.reviewRequired&&!order.dateConfirmed) errors.push('подтверди дату конвертации');
    if (order.reviewRequired&&!order.userConfirmed) errors.push('подтверди выполнение обмена и итоговые суммы');
    if (order.captureKind === 'quote'&&!(order.reviewRequired&&order.dateConfirmed&&order.userConfirmed)) errors.push('нужно подтверждение, что обмен выполнен и суммы совпадают с итоговыми');
    if (order.status !== 'completed') errors.push('нужна уже выполненная конвертация');
    if (!ASSETS.includes(order.fromAsset) || !ASSETS.includes(order.toAsset) || order.fromAsset === order.toAsset) errors.push('конвертация должна быть между USDT и USDC');
    for (const field of ['fromTotal','toTotal']) if (!Number.isFinite(Number(order[field])) || Number(order[field]) <= 0) errors.push(`${field}: нужно число больше нуля`);
    for (const field of ['feeFrom','feeTo']) if (order[field] == null || !Number.isFinite(Number(order[field])) || Number(order[field]) < 0) errors.push(`${field}: укажи комиссию или 0, если её не было`);
    if (order.fiatFee != null && (!Number.isFinite(Number(order.fiatFee)) || Number(order.fiatFee) < 0)) errors.push('fiatFee: нужно число не меньше нуля');
    if (!validDate(order.createdAt)) errors.push('createdAt: YYYY-MM-DD HH:mm:ss');
    if (typeof order.orderId !== 'string' || !/^[A-Za-z0-9_-]{6,100}$/.test(order.orderId)) errors.push('orderId: укажи ID выполненной конвертации');
    return { errors, warnings };
  }
  if (!['buy', 'sell'].includes(order.side)) errors.push('тип: buy или sell');
  if (order.status !== 'completed') errors.push('на скриншоте нет подтверждения «Завершено»');
  if (!ASSETS.includes(order.asset) || order.currency !== 'UAH') errors.push('поддерживаются только USDT/UAH и USDC/UAH');
  for (const key of ['fiat', 'price', 'nominal', 'total']) {
    if (!Number.isFinite(order[key]) || order[key] <= 0) errors.push(`${key}: нужно число больше нуля`);
  }
  if (!Number.isFinite(order.fee) || order.fee < 0) errors.push('fee: нужна комиссия ≥ 0');
  if (order.fiatFee != null && (!Number.isFinite(Number(order.fiatFee)) || Number(order.fiatFee) < 0)) errors.push('fiatFee: расходы в гривнах должны быть не меньше нуля');
  if (typeof order.orderId !== 'string' || !/^\d{15,30}$/.test(order.orderId)) errors.push('orderId: нужны все цифры номера ордера в текстовом виде');
  if (!validDate(order.createdAt)) errors.push('createdAt: YYYY-MM-DD HH:mm:ss');
  if (typeof order.counterparty !== 'string' || !order.counterparty.trim() || order.counterparty.length > 120) errors.push('counterparty: укажи контрагента');
  if (Number.isFinite(order.nominal) && Number.isFinite(order.fee) && Number.isFinite(order.total)) {
    const expected = order.side === 'buy' ? order.nominal - order.fee : order.nominal + order.fee;
    if (Math.abs(expected - order.total) > 0.000001) errors.push('nominal / fee / total не сходятся: покупка = номинал − комиссия, продажа = номинал + комиссия');
    if (order.fee > order.nominal * 0.1) warnings.push('Комиссия больше 10% номинала — проверь скриншот.');
  }
  if (order.fiat > 0 && order.price > 0 && order.nominal > 0) {
    const difference = Math.abs(order.fiat / order.price - order.nominal);
    if (difference > 0.02) errors.push(`fiat / price отличается от nominal более чем на 0,02 ${order.asset ?? 'монеты'}`);
  }
  return { errors, warnings };
}

const labels = { asset: 'Монета', side: 'Тип', fiat: 'Сумма, ₴', price: 'Курс ордера', nominal: 'Номинал без комиссии', fee: 'Комиссия', total: 'Зачислено / списано', orderId: '№ ордера', createdAt: 'Дата и время', counterparty: 'Контрагент' };
export function preview(order, id) {
  const result = validate(order);
  if(order.side==='convert'&&order.reviewRequired){
    const date=order.createdAt.slice(0,10).split('-').reverse().join('.');
    const source={capture:'со скриншота',current:'предложено по времени отправки',receipt:'из деталей обмена',manual:'указано тобой'}[order.timeSource]??'для учета';
    const ready=!validate({...order,status:'completed',dateConfirmed:true,userConfirmed:true}).errors.length;
    return [`Конвертация ${id}`,
      `Списано: ${order.fromTotal??'не распознано'} ${order.fromAsset??''}`,
      `Получено: ${order.toTotal??'не распознано'} ${order.toAsset??''}`,
      ...(!ASSETS.includes(order.fromAsset)||!ASSETS.includes(order.toAsset)?['Комиссию проверю после распознавания обеих монет.']:order.feesUnspecified?['Отдельная комиссия на скриншоте не указана. Подтверди итоговое списание и получение с учетом всех комиссий.']:[`Комиссия: ${order.feeFrom} ${order.fromAsset} / ${order.feeTo} ${order.toAsset}`]),
      `Дополнительные расходы, ₴: ${order.fiatFee??0}`,
      `Время для учета: ${order.createdAt.slice(11)} (${source}; можно изменить вместе с датой).`,
      order.dateConfirmed?`Дата: ${date}`:`Конвертация произошла ${date}?`,
      ...(order.dateConfirmed?result.errors.filter(e=>!e.includes('подтверди выполнение')&&!e.includes('нужно подтверждение')&&!e.includes('нужна уже выполненная')).map(e=>`❗ ${e}`):[]),
      order.dateConfirmed?(ready?'Нажми «Обмен выполнен — записать», только если обмен уже состоялся и указанные суммы совпадают с итоговыми.':'Не все данные прочитаны. Нажми «Исправить суммы» или пришли этот скриншот ещё раз.'):'После выбора даты проверь суммы и подтверди выполненный обмен.'].join('\n');
  }
  if (order.side === 'convert' && order.captureKind === 'quote') return [`Предварительная конвертация ${id}`,
    `Из: ${order.fromTotal ?? 'не распознано'} ${order.fromAsset ?? ''}`,
    `В: ${order.toTotal ?? 'не распознано'} ${order.toAsset ?? ''}`,
    'Это экран до выполнения обмена. Суммы могут измениться.',
    'Открой выполненную конвертацию в истории Binance и пришли её полный скриншот с датой, ID и комиссией. Этот экран в таблицу не записан.'].join('\n');
  if (order.side === 'convert') return [`Конвертация ${id}`,
    `Списано: ${order.fromTotal ?? 'не указано'} ${order.fromAsset ?? ''}`,
    `Получено: ${order.toTotal ?? 'не указано'} ${order.toAsset ?? ''}`,
    `Комиссия, ${order.fromAsset ?? 'списанная монета'}: ${order.feeFrom ?? 'не распознано'}`,
    `Комиссия, ${order.toAsset ?? 'полученная монета'}: ${order.feeTo ?? 'не распознано'}`,
    `Дополнительные расходы, ₴: ${order.fiatFee ?? 0}`,
    `ID: ${order.orderId ?? 'не указано'}`, `Дата и время: ${order.createdAt ?? 'не указано'}`,
    ...result.errors.map(error=>`❗ ${error}`),
    'Списано и получено — итоговые изменения баланса с учётом комиссий. Комиссии повторно не вычитаются.'].join('\n');
  const asset = ASSETS.includes(order.asset) ? order.asset : 'монеты';
  return [`Ордер ${id}`, ...FIELDS.map(key => `${labels[key]}${['nominal','fee','total'].includes(key) ? `, ${asset}` : ''}: ${key === 'side' ? ({ buy: 'Покупка', sell: 'Продажа' }[order.side] ?? 'не распознано') : (order[key] ?? 'не распознано')}`),
    ...(order.total > 0 && order.fiat > 0 ? [`Фактический курс: ${round(order.fiat / order.total, 4)} ₴/${asset}`] : []),
    ...result.errors.map(e => `❗ ${e}`), ...result.warnings.map(e => `⚠ ${e}`),
    'Сверь номер, дату, суммы и комиссию со скриншотом.'].join('\n');
}

export function applyEdit(order, text) {
  const edited = { ...order };
  const lines = text.replace(/^\/edit(?:@\w+)?\s+[a-f0-9]+\s*/i, '').split('\n').filter(s => s.trim());
  if (!lines.length) throw new Error('Пришли поля в формате fiat=660, каждое с новой строки.');
  for (const line of lines) {
    const split = line.indexOf('=');
    const key = line.slice(0, split).trim(), value = line.slice(split + 1).trim();
    if (split < 1 || !editable.has(key)) throw new Error(`Неизвестное поле: ${key}.`);
    edited[key] = ['fiat', 'price', 'nominal', 'fee', 'total', 'fromTotal', 'toTotal', 'feeFrom', 'feeTo', 'fiatFee'].includes(key) ? number(value) : ['asset','fromAsset','toAsset'].includes(key) ? value.toUpperCase() : value;
  }
  return edited;
}
