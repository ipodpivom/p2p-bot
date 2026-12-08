import {createHash} from 'node:crypto';
import {validDate} from './order.mjs';

export function kyivTimestamp(now=new Date()){
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kiev',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(now);
 const p=Object.fromEntries(parts.map(part=>[part.type,part.value]));
 return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
export const internalConversionId=(hash,userId)=>'BOTCONV_'+createHash('sha256').update(String(userId)+':'+hash).digest('hex').slice(0,32);

// A screenshot without a receipt is evidence for amounts only. Completion and
// the proposed accounting date require separate, persisted user confirmations.
export function prepareConversionReview(order,{hash,userId,now=new Date()}){
 if(order.side!=='convert'||order.reviewRequired)return order;
 const current=kyivTimestamp(now),printedDate=validDate(order.createdAt);
 const captureTime=/^\d{2}:\d{2}:\d{2}$/.test(order.captureTime??'')&&validDate(current.slice(0,10)+' '+order.captureTime)?order.captureTime:null;
 const createdAt=printedDate?order.createdAt:current.slice(0,10)+' '+(captureTime??current.slice(11));
 const internalId=!order.orderId;
 return {...order,reviewRequired:true,dateConfirmed:false,userConfirmed:false,
  orderId:order.orderId||internalConversionId(hash,userId),internalId,createdAt,
  timeSource:printedDate?'receipt':captureTime?'capture':'current',
  feesUnspecified:order.feeFrom==null||order.feeTo==null,
  feeFrom:order.feeFrom??0,feeTo:order.feeTo??0,fiatFee:order.fiatFee??0};
}

export function parseConversionDate(text,previous){
 const m=text.trim().match(/^(?:(\d{2})\.(\d{2})\.(20\d{2})|(20\d{2})-(\d{2})-(\d{2}))(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
 if(!m)return null;
 const date=m[3]?`${m[3]}-${m[2]}-${m[1]}`:`${m[4]}-${m[5]}-${m[6]}`;
 const time=m[7]?`${m[7]}:${m[8]}:${m[9]??'00'}`:previous.slice(11);
 return validDate(date+' '+time)?date+' '+time:null;
}
