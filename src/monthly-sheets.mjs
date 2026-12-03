import { Sheets, HEADERS, a1 } from './sheets.mjs';
import { validate, dateSerial } from './order.mjs';
import { JOURNAL, OVERVIEW, OPENING, MARKER, STYLE_SUFFIX, MONTHLY_HEADERS, readOperation, workbookViews } from './monthly-layout.mjs';
import { dashboardStyleRequests, dataStyleRequests } from './monthly-style.mjs';

const string = value => ({userEnteredValue:{stringValue:String(value)}});
const cell = value => value === '' || value == null ? {} : typeof value==='number' ? {userEnteredValue:{numberValue:value}} : string(value);
export class MonthlySheets extends Sheets {
  constructor(cfg,request){super(cfg,request);this.queue=Promise.resolve();}
  serial(action){const result=this.queue.then(action);this.queue=result.catch(()=>{});return result;}
  currentMonth(){
    if(this.cfg.reportMonth)return this.cfg.reportMonth;
    const parts=new Intl.DateTimeFormat('en',{timeZone:'Europe/Kiev',year:'numeric',month:'2-digit'}).formatToParts(new Date());
    return `${parts.find(p=>p.type==='year').value}-${parts.find(p=>p.type==='month').value}`;
  }
  async read(title,range){return (await this.api(`/values/${encodeURIComponent(`${a1(title)}!${range}`)}?valueRenderOption=UNFORMATTED_VALUE`)).values??[];}
  async checkMarker(title,role){
    const marker=(await this.read(title,'A1:A1'))[0]?.[0];
    if(marker!==MARKER+role&&marker!==MARKER+role+STYLE_SUFFIX)throw new Error(`Лист «${title}» уже существует с другой структурой. Он не изменён.`);
    return marker;
  }
  async state(){
    const meta=await this.api('?fields=properties(locale,timeZone),sheets(properties(sheetId,title,gridProperties))');
    const journal=meta.sheets.find(s=>s.properties.title===JOURNAL)?.properties;
    let orders=[];
    if(journal){
      await this.checkMarker(JOURNAL,'journal');
      const header=(await this.read(JOURNAL,'A12:U12'))[0]??[];
      if(MONTHLY_HEADERS.some((value,index)=>value!==header[index]))throw new Error('Заголовки листа «Операции» изменились. Запись остановлена.');
      const rows=await this.read(JOURNAL,`A13:U${journal.gridProperties.rowCount}`);
      orders=rows.flatMap((row,index)=>{
        if(!row.slice(1,15).some(v=>v!==''&&v!=null))return [];
        try{
          const order=readOperation(row);
          const errors=validate(order).errors.filter(error=>!(/^legacy-\d+-\d+$/.test(order.orderId)&&error.startsWith('orderId:')));
          if(errors.length)throw new Error(errors.join('; '));
          return [order];
        }catch(error){throw new Error(`Операции, строка ${index+13}: ${error.message}`);}
      });
    }else{
      const legacy=meta.sheets.find(s=>s.properties.title===this.cfg.sheetName)?.properties;
      if(legacy){
        const [header=[],...rows]=await this.read(this.cfg.sheetName,`B12:L${legacy.gridProperties.rowCount}`);
        if(HEADERS.some((value,index)=>value!==header[index]))throw new Error('Структура старого журнала изменилась. Автоматический перенос остановлен.');
        orders=rows.flatMap((row,index)=>{
          if(![1,2,3,4,5,7,10].some(c=>row[c]!==''&&row[c]!=null))return [];
          if(!['Покупка','Продажа'].includes(row[2])||typeof row[1]!=='number'||!(row[4]>0))throw new Error(`Старый журнал, строка ${index+13}: нужно проверить дату, тип и сумму.`);
          const orderId=typeof row[10]==='string'&&/^\d{15,30}$/.test(row[10])?row[10]:`legacy-${legacy.sheetId}-${index+13}`;
          const createdAt=new Date(Math.round((row[1]-25569)*86400)*1000).toISOString().slice(0,19).replace('T',' ');
          return [{side:row[2]==='Покупка'?'buy':'sell',status:'completed',asset:'USDT',currency:'UAH',createdAt,
            counterparty:String(row[3]??''),fiat:row[4],price:row[5],nominal:row[6],fee:row[7],total:row[8],orderId}];
        });
      }
    }
    let opening=null,openingRows=[],estimate=null;
    if(meta.sheets.some(s=>s.properties.title===OPENING)){
      await this.checkMarker(OPENING,'opening');openingRows=await this.read(OPENING,'A1:C12');const rows=openingRows.slice(3,5);
      if(rows[0]?.[0]!=='USDT'||rows[1]?.[0]!=='USDC')throw new Error('На листе начальных остатков должны быть строки USDT и USDC.');
      if(rows.every(row=>row[1]!==''&&row[1]!=null&&row[2]!==''&&row[2]!=null))opening=Object.fromEntries(rows.map(row=>[row[0],{quantity:row[1],costUAH:row[2]}]));
      if(openingRows[7]?.[1]==='Расчетный')estimate={quantityUSDT:openingRows[8]?.[1],expenseUAH:openingRows[9]?.[1],month:String(openingRows[10]?.[1]??'')};
    }
    return {meta,orders,opening,openingRows,estimate};
  }
  async inspect(){const state=await this.state();return {locale:state.meta.properties?.locale??'ru_RU',timezone:state.meta.properties?.timeZone};}
  async write(state,orders){
    if(orders.length>10000)throw new Error('В журнале больше 10000 операций. Нужно расширить предел отчётов.');
    const {views,report}=workbookViews(orders,state.opening,this.currentMonth(),state.estimate);
    const openingRows=state.openingRows??[];
    views.push({title:OPENING,role:'opening',rows:[[MARKER+'opening'+STYLE_SUFFIX],['Остаток перед первой операцией журнала'],
      ['Монета','Количество','Сколько гривен было потрачено'],openingRows[3]??['USDT','',''],openingRows[4]??['USDC','',''],
      ['Точные начальные данные — в строках 4–5. Если не помнишь, оставь пустым. Ниже — отдельные допущения для расчетной статистики.'],['После заполнения отправь боту /refresh. Точные данные имеют приоритет над расчетным режимом.'],
      ['Режим расчета',openingRows[7]?.[1]??'Точный'],['Расчетный старт USDT',openingRows[8]?.[1]??''],
      ['Однократный расход, UAH',openingRows[9]?.[1]??''],['Месяц расхода',openingRows[10]?.[1]??''],
      ['Основание',openingRows[11]?.[1]??'']]});
    const requests=[];
    let nextId=Math.max(0,...state.meta.sheets.map(s=>s.properties.sheetId))+1;
    for(const view of views){
      const existing=state.meta.sheets.find(s=>s.properties.title===view.title)?.properties;
      const marker=existing?await this.checkMarker(view.title,view.role):null;
      const id=existing?.sheetId??nextId++,rowCount=Math.max(existing?.gridProperties?.rowCount??0,view.rows.length+20,100),columns=21;
      if(!existing)requests.push({addSheet:{properties:{sheetId:id,title:view.title,gridProperties:{rowCount,columnCount:columns,frozenRowCount:view.role==='opening'?3:12}}}});
      else{
        if(rowCount>existing.gridProperties.rowCount)requests.push({appendDimension:{sheetId:id,dimension:'ROWS',length:rowCount-existing.gridProperties.rowCount}});
        if(existing.gridProperties.columnCount<columns)requests.push({appendDimension:{sheetId:id,dimension:'COLUMNS',length:columns-existing.gridProperties.columnCount}});
      }
      requests.push({updateCells:{range:{sheetId:id,startRowIndex:0,endRowIndex:rowCount,startColumnIndex:0,endColumnIndex:columns},rows:Array.from({length:rowCount},(_,row)=>({values:Array.from({length:columns},(_,column)=>cell(view.rows[row]?.[column]))})),fields:'userEnteredValue'}});
      if(marker!==MARKER+view.role+STYLE_SUFFIX)requests.push(...dashboardStyleRequests(id,view.role,rowCount));
      requests.push(...dataStyleRequests(id,view.role,rowCount));
      if(view.role==='journal'){
        requests.push({setDataValidation:{range:{sheetId:id,startRowIndex:12,endRowIndex:rowCount,startColumnIndex:2,endColumnIndex:3},rule:{condition:{type:'ONE_OF_LIST',values:['Покупка','Продажа','Конвертация'].map(userEnteredValue=>({userEnteredValue}))},strict:true,showCustomUi:true}}});
      }
      if(view.role==='opening')requests.push({setDataValidation:{range:{sheetId:id,startRowIndex:7,endRowIndex:8,startColumnIndex:1,endColumnIndex:2},rule:{condition:{type:'ONE_OF_LIST',values:['Точный','Расчетный'].map(userEnteredValue=>({userEnteredValue}))},strict:true,showCustomUi:true}}});
      if(view.role==='overview'){
        this.overviewId=id;
        requests.push({updateSheetProperties:{properties:{sheetId:id,index:0},fields:'index'}});
      }
      if(view.role!=='opening')requests.push({setBasicFilter:{filter:{range:{sheetId:id,startRowIndex:11,endRowIndex:Math.max(view.rows.length,13),startColumnIndex:0,endColumnIndex:view.role==='overview'?9:view.role==='journal'?columns:13}}}});
    }
    await this.api(':batchUpdate',{method:'POST',body:JSON.stringify({requests})});
    return report;
  }
  refresh(){return this.serial(async()=>{const state=await this.state();return this.write(state,state.orders);});}
  async locate(order){
    const state=await this.state(),index=state.orders.findIndex(old=>old.orderId===order.orderId&&(old.side==='convert')===(order.side==='convert'));
    return index<0?null:{row:index+13,sheetName:JOURNAL};
  }
  save(order){return this.serial(async()=>{
    const validation=validate(order);if(validation.errors.length)throw new Error(validation.errors.join('; '));
    const state=await this.state(),same=state.orders.findIndex(old=>old.orderId===order.orderId&&(old.side==='convert')===(order.side==='convert'));
    if(same>=0){await this.write(state,state.orders);return {existing:true,by:'id',row:same+13,sheetName:JOURNAL};}
    const legacy=order.side!=='convert'?state.orders.findIndex(old=>old.orderId.startsWith('legacy-')&&old.side===order.side&&old.createdAt===order.createdAt&&Math.abs(old.fiat-order.fiat)<.005&&Math.abs(old.price-order.price)<.000001):-1;
    if(legacy>=0)return {existing:true,by:'fingerprint',row:legacy+13,sheetName:JOURNAL};
    const orders=[...state.orders,order].sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
    await this.write(state,orders);
    const ids=await this.read(JOURNAL,`O13:O${orders.length+12}`);
    const row=ids.findIndex(value=>String(value[0])===order.orderId)+13;
    if(row<13)throw new Error('Не удалось подтвердить запись. Повтори подтверждение: ID защитит от дубля.');
    return {existing:false,row,sheetName:JOURNAL};
  });}
  async summary(){
    const report=await this.refresh(),t=report.totals;
    return `Общая статистика${report.estimated?' (расчетная)':''}:\nПокупки: ${t.purchasesUAH} ₴\nПродажи после расходов: ${t.proceedsUAH} ₴\nПрибыль: ${t.realizedProfitUAH??'нужна сверка начальных остатков'}${t.realizedProfitUAH==null?'':' ₴'}\nКонвертаций: ${t.conversions}\nОстаток USDT: ${report.closing?.USDT.quantity??'не определён'}\nОстаток USDC: ${report.closing?.USDC.quantity??'не определён'}${report.notice?`\n${report.notice}`:''}${report.error?`\n${report.error}`:''}`;
  }
  async tableUrl(){
    if(this.overviewId==null){
      const state=await this.state(),overview=state.meta.sheets.find(s=>s.properties.title===OVERVIEW);
      if(overview)this.overviewId=overview.properties.sheetId;else await this.refresh();
    }
    return `https://docs.google.com/spreadsheets/d/${this.cfg.spreadsheetId}/edit#gid=${this.overviewId}`;
  }
}
