import {number,round} from './order.mjs';

const ASSET=/^USD[TC]$/i;
const TITLE=/Конвертац|Конвертув|Конверс|Обм[іе]н|Convert|Conversion/iu;
const FEE=/Ком[иіi!l1]?с|Fees?/iu;
const QUOTE=/Подтвердить|Підтвердити|Предпросмотр|Попередн[іи]й перегляд|Передперегляд|\bPreview\b|\bConfirm(?:\s+order)?\b/iu;
const COMPLETE=/^(?:Завершено|Виконано|Усп[еі]шно|Усп[еі]шна|Completed|Success|Successful|Converted)$/iu;
const FROM=/^(?:Из|Із|З|From|Списано|Віддано|Отдано)(?:\s*:)?$/iu;
const TO=/^(?:В|У|До|To|Получено|Отримано)(?:\s*:)?$/iu;
const ID_LABEL=/\bID\b|№|Номер|Ідентифікатор|(?:[IІ1l][DОO0]\s+)?ордера|ордеру|Order\s*(?:ID|No)/iu;
const left=row=>row.words.filter(w=>w.x<0.46).map(w=>w.text).join(' ').trim();
const numeric=text=>{
 const value=number(text.replace(/\bUSD[TC]\b/gi,'').replace(/[−–]/g,'-').trim());
 return value!==null&&value>=0?value:null;
};

// Input rows keep both layout and OCR pass provenance. Read printed net amounts,
// never multiply a rate or use the wallet balance behind a confirmation dialog.
export function parseConversionOcr(result,rows,rightRows){
 if(rows.some(r=>/(?:Купить|Купити|Куп[іи]вля|Продать|Продати|Продаж|Buy|Sell)\s+USD[TC]/iu.test(r.text)))return null;
 const title=rows.find(r=>TITLE.test(r.text));
 const directionLabels=rows.some(r=>FROM.test(left(r)))&&rows.some(r=>TO.test(left(r)));
 if(!title&&!directionLabels)return null;
 const hasReceiptDetails=rows.some(r=>ID_LABEL.test(left(r)))&&rows.some(r=>/Время|Час|Дата|Date|Time/iu.test(left(r)));
 const quote=rows.some(r=>QUOTE.test(r.text))||!hasReceiptDetails&&rows.some(r=>/Мгновенно|Митт[еє]во|\bInstant\b|Макс\.|\bMax\./iu.test(r.text));
 const modal=rows.findLast(r=>/Подтвердить\s+ордер|Підтвердити\s+ордер|Confirm\s+order/iu.test(r.text));
 const start=modal?.cy??title?.cy??0;
 const active=rows.filter(r=>r.cy>start);
 const aligned=(row,limit=.018)=>{
  const candidate=[...rightRows].sort((a,b)=>Math.abs(a.cy-row.cy)-Math.abs(b.cy-row.cy))[0];
  return candidate&&Math.abs(candidate.cy-row.cy)<limit?candidate.text:'';
 };
 const amounts=active.flatMap(row=>{
  if(FEE.test(row.text)||/=/i.test(row.text))return [];
  const assets=[...new Set(row.words.filter(w=>ASSET.test(w.text)).map(w=>w.text.toUpperCase()))];
  if(assets.length!==1)return [];
  const right=aligned(row),full=row.words.filter(w=>w.x>.46).map(w=>w.text).join(' ');
  const readRight=numeric(right),readFull=numeric(full);
  if(readRight===null&&readFull===null)return [];
  const amount=readRight!==null&&readFull!==null&&readRight.toFixed(8)!==readFull.toFixed(8)?null:readRight??readFull;
  return [{row,asset:assets[0],amount}];
 });
 // Footer icons can be OCR'd as the one-letter label «В». Direction labels
 // must precede the amounts; a bottom navigation icon must not steal the target.
 const lastAmountY=amounts.at(-1)?.row.cy??start;
 const fromLabel=active.find(r=>r.cy<=lastAmountY+.01&&FROM.test(left(r))),toLabel=active.find(r=>r.cy<=lastAmountY+.01&&TO.test(left(r)));
 const next=(label)=>label&&amounts.find(a=>a.row.cy>=label.cy-.01&&a.row.cy-label.cy<.09);
 const from=fromLabel?next(fromLabel):amounts[0],to=toLabel?next(toLabel):amounts.find(a=>a.row.cy>(from?.row.cy??0)&&a.asset!==from?.asset);
 // Keep incomplete conversion receipts as drafts; validation still blocks saving.
 if(!title&&!quote&&(!from||!to))return null;
 const completed=!quote&&rows.some(r=>!/(?:^|\s)(?:не|not|pending|отмен\p{L}*|скасован\p{L}*)(?=\s|$)/iu.test(r.text)&&r.words.some(w=>COMPLETE.test(w.text)||result.completedBadge===true&&/^Завершити$/iu.test(w.text)));
 const order={side:'convert',status:completed?'completed':null,fromAsset:from?.asset??null,fromTotal:from?.amount??null,
  toAsset:to?.asset??null,toTotal:to?.amount??null,feeFrom:null,feeTo:null,fiatFee:0,orderId:null,createdAt:null,captureKind:quote?'quote':'conversion'};
 const clock=rows.filter(r=>r.cy<.07).flatMap(r=>r.words).find(w=>/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(w.text));
 if(clock)order.captureTime=clock.text.padStart(5,'0')+':00';
 const feeRows=active.filter(r=>FEE.test(left(r)));
 const fees=[];
 for(const row of feeRows){
  const near=active.filter(r=>r.cy>=row.cy-.01&&r.cy<row.cy+.035);
  const feeRow=near.find(r=>ASSET.test(r.words.find(w=>ASSET.test(w.text))?.text??''))??row;
  const assets=[...new Set(feeRow.words.filter(w=>ASSET.test(w.text)).map(w=>w.text.toUpperCase()))];
  const amount=numeric(aligned(feeRow)||feeRow.words.filter(w=>w.x>.46).map(w=>w.text).join(' '));
  if(amount!==null&&amount>=0&&assets.length===1)fees.push({asset:assets[0],amount});
 }
 if(fees.length&&fees.length===feeRows.length&&fees.every(f=>[order.fromAsset,order.toAsset].includes(f.asset))){
  order.feeFrom=round(fees.filter(f=>f.asset===order.fromAsset).reduce((sum,f)=>sum+f.amount,0));
  order.feeTo=round(fees.filter(f=>f.asset===order.toAsset).reduce((sum,f)=>sum+f.amount,0));
 }
 const dateLabel=active.find(r=>/Время|Час|Дата|Date|Time|Created/iu.test(left(r)));
 if(dateLabel){
  const line=(aligned(dateLabel,.03)||dateLabel.text).replace(/\s*([:-])\s*/g,'$1');
  const match=line.match(/(20\d{2}-\d{2}-\d{2})\s*(\d{2}:\d{2}:\d{2})/);
  if(match)order.createdAt=`${match[1]} ${match[2]}`;
 }
 const idLabel=active.find(r=>ID_LABEL.test(left(r)));
 if(idLabel){
  const text=aligned(idLabel,.03).replace(/\s/g,'');
  const match=text.match(/^[A-Za-z0-9_-]{6,100}$/);
  if(match&&!ASSET.test(text))order.orderId=match[0];
 }
 return order;
}
