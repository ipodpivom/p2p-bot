// The original workbook's blue heading and five colored KPI panels, with both coins.
const rgb=hex=>({red:parseInt(hex.slice(0,2),16)/255,green:parseInt(hex.slice(2,4),16)/255,blue:parseInt(hex.slice(4,6),16)/255});
const blue=rgb('3B618C'),white=rgb('FFFFFF'),ink=rgb('26364B'),muted=rgb('64748B');
const money={type:'NUMBER',pattern:'#,##0.00" ₴";[Red]-#,##0.00" ₴"'};
const number={type:'NUMBER',pattern:'0.00######'};
export function dashboardStyleRequests(id,role,rowCount){
 const r=(a,b,c=0,d=13)=>({sheetId:id,startRowIndex:a,endRowIndex:b,startColumnIndex:c,endColumnIndex:d});
 const requests=[];
 const format=(range,userEnteredFormat,fields='userEnteredFormat')=>requests.push({repeatCell:{range,cell:{userEnteredFormat},fields}});
 const merge=(row,start=0,end=13)=>requests.push({mergeCells:{range:r(row,row+1,start,end),mergeType:'MERGE_ALL'}});
 const rows=(startIndex,endIndex,pixelSize)=>requests.push({updateDimensionProperties:{range:{sheetId:id,dimension:'ROWS',startIndex,endIndex},properties:{pixelSize},fields:'pixelSize'}});
 const columns=role==='journal'?[42,155,115,90,120,90,120,115,115,125,120,120,105,185,220]:role==='overview'?[110,125,125,125,120,135,135,145,145,100,100,100,110]:[42,155,110,130,165,105,100,110,135,135,105,105,205];
 requests.push({unmergeCells:{range:r(1,12,0,21)}});
 format(r(0,rowCount,0,role==='journal'?21:13),{backgroundColor:white,textFormat:{fontFamily:'Arial',fontSize:10,foregroundColor:ink},verticalAlignment:'MIDDLE',numberFormat:number,wrapStrategy:'CLIP'});
 requests.push({updateSheetProperties:{properties:{sheetId:id,gridProperties:{hideGridlines:true,frozenRowCount:role==='opening'?3:12}},fields:'gridProperties.hideGridlines,gridProperties.frozenRowCount'}});
 requests.push({updateDimensionProperties:{range:{sheetId:id,dimension:'ROWS',startIndex:0,endIndex:1},properties:{hiddenByUser:true},fields:'hiddenByUser'}});
 for(const [index,width] of columns.entries())requests.push({updateDimensionProperties:{range:{sheetId:id,dimension:'COLUMNS',startIndex:index,endIndex:index+1},properties:{pixelSize:width,hiddenByUser:false},fields:'pixelSize,hiddenByUser'}});
 requests.push({updateDimensionProperties:{range:{sheetId:id,dimension:'COLUMNS',startIndex:role==='journal'?15:13,endIndex:21},properties:{hiddenByUser:true},fields:'hiddenByUser'}});
 merge(1);format(r(1,2),{backgroundColor:blue,textFormat:{fontFamily:'Arial',bold:true,fontSize:16,foregroundColor:white},horizontalAlignment:'CENTER',verticalAlignment:'MIDDLE'});rows(1,2,36);
 if(role==='opening'){
   for(const [index,width] of [320,250,300].entries())requests.push({updateDimensionProperties:{range:{sheetId:id,dimension:'COLUMNS',startIndex:index,endIndex:index+1},properties:{pixelSize:width},fields:'pixelSize'}});
   format(r(2,3,0,3),{backgroundColor:blue,textFormat:{bold:true,foregroundColor:white},wrapStrategy:'WRAP'});rows(2,3,40);
   format(r(3,5,0,3),{backgroundColor:rgb('EFF6FF'),numberFormat:number},'userEnteredFormat.backgroundColor,userEnteredFormat.numberFormat');
   for(const row of [5,6])merge(row);
   merge(11,1,13);format(r(5,12),{wrapStrategy:'WRAP'},'userEnteredFormat.wrapStrategy');rows(3,12,40);
   format(r(7,11,0,1),{textFormat:{bold:true,foregroundColor:ink}},'userEnteredFormat.textFormat');
   return requests;
 }
 merge(2);format(r(2,3),{backgroundColor:blue,textFormat:{foregroundColor:white,fontSize:10},wrapStrategy:'WRAP',horizontalAlignment:'CENTER',verticalAlignment:'MIDDLE'});rows(2,3,38);
 const cards=[[0,2,'EEF4FF','1E40AF'],[2,4,'F0FDF4','166534'],[4,7,'FFFBEB','B45309'],[7,9,'F5F3FF','5B4D7D'],[9,13,'ECFDF5','047857']];
 for(const [start,end,fill,color] of cards){
   for(let row=3;row<9;row++)merge(row,start,end);
   format(r(3,9,start,end),{backgroundColor:rgb(fill),textFormat:{fontFamily:'Arial',fontSize:9,foregroundColor:muted},horizontalAlignment:'CENTER',verticalAlignment:'MIDDLE',wrapStrategy:'WRAP'});
   format(r(3,4,start,end),{textFormat:{bold:true,fontSize:10,foregroundColor:rgb(color)}},'userEnteredFormat.textFormat');
   format(r(4,5,start,end),{textFormat:{bold:true,fontSize:start===7?17:21,foregroundColor:rgb(color)},numberFormat:money},'userEnteredFormat.textFormat,userEnteredFormat.numberFormat');
   format(r(6,7,start,end),{textFormat:{bold:true,fontSize:12,foregroundColor:rgb(color)}},'userEnteredFormat.textFormat');
   format(r(8,9,start,end),{textFormat:{fontSize:10,bold:true,foregroundColor:rgb(color)}},'userEnteredFormat.textFormat');
 }
 format(r(6,7,9,13),{numberFormat:{type:'PERCENT',pattern:'0.00%'}},'userEnteredFormat.numberFormat');
 for(const [c1,c2]of[[4,7],[7,9]])format(r(8,9,c1,c2),{numberFormat:money},'userEnteredFormat.numberFormat');
 for(const [a,b,size]of[[3,4,26],[4,5,44],[5,6,24],[6,7,32],[7,8,25],[8,9,32],[9,10,34],[10,11,28],[11,12,48]])rows(a,b,size);
 merge(9);format(r(9,10),{textFormat:{fontSize:9,foregroundColor:muted},wrapStrategy:'WRAP'},'userEnteredFormat.textFormat,userEnteredFormat.wrapStrategy');
 merge(10);format(r(10,12,0,role==='journal'?21:13),{backgroundColor:blue,textFormat:{fontFamily:'Arial',bold:true,foregroundColor:white,fontSize:10},verticalAlignment:'MIDDLE',horizontalAlignment:'CENTER',wrapStrategy:'WRAP'});
 const end=role==='journal'?21:role==='overview'?9:13;
 requests.push({addConditionalFormatRule:{index:0,rule:{ranges:[{sheetId:id,startRowIndex:12,startColumnIndex:0,endColumnIndex:end}],booleanRule:{condition:{type:'CUSTOM_FORMULA',values:[{userEnteredValue:'=ISEVEN(ROW())*($A13<>"")'}]},format:{backgroundColor:rgb('F4F7FC')}}}}});
 if(role!=='overview')for(const [type,color]of[['Покупка','166534'],['Продажа','BE123C'],['Конвертация','1D4ED8']])requests.push({addConditionalFormatRule:{index:0,rule:{ranges:[{sheetId:id,startRowIndex:12,startColumnIndex:2,endColumnIndex:3}],booleanRule:{condition:{type:'TEXT_EQ',values:[{userEnteredValue:type}]},format:{textFormat:{bold:true,foregroundColor:rgb(color)}}}}}});
 return requests;
}
export function dataStyleRequests(id,role,rowCount){
 if(role==='opening')return [];
 const r=(start,end)=>({sheetId:id,startRowIndex:12,endRowIndex:rowCount,startColumnIndex:start,endColumnIndex:end});
 const requests=[];
 const format=(start,end,numberFormat)=>requests.push({repeatCell:{range:r(start,end),cell:{userEnteredFormat:{numberFormat}},fields:'userEnteredFormat.numberFormat'}});
 requests.push({repeatCell:{range:r(0,role==='journal'?21:13),cell:{userEnteredFormat:{textFormat:{fontFamily:'Arial',fontSize:10},verticalAlignment:'MIDDLE',wrapStrategy:'CLIP',padding:{top:3,bottom:3,left:8,right:8}}},fields:'userEnteredFormat.textFormat.fontFamily,userEnteredFormat.textFormat.fontSize,userEnteredFormat.verticalAlignment,userEnteredFormat.wrapStrategy,userEnteredFormat.padding'}});
 requests.push({updateDimensionProperties:{range:{sheetId:id,dimension:'ROWS',startIndex:12,endIndex:rowCount},properties:{pixelSize:34},fields:'pixelSize'}});
 if(role==='overview'){
   format(0,1,{type:'TEXT',pattern:'@'});format(1,4,money);format(4,5,{type:'NUMBER',pattern:'0'});format(5,7,number);format(7,9,money);
 }else{
   format(0,1,{type:'NUMBER',pattern:'0'});format(1,2,{type:'DATE_TIME',pattern:'yyyy-mm-dd hh:mm:ss'});
   format(role==='journal'?14:12,role==='journal'?15:13,{type:'TEXT',pattern:'@'});
   if(role==='journal')for(const[a,b]of[[7,9],[15,17],[19,21]])format(a,b,money);
   else{format(5,6,money);format(6,8,number);format(9,10,number);format(10,11,{type:'NUMBER',pattern:'0.0000'});format(11,12,money);for(const[a,b]of[[3,4],[8,10]])requests.push({repeatCell:{range:r(a,b),cell:{userEnteredFormat:{wrapStrategy:'WRAP'}},fields:'userEnteredFormat.wrapStrategy'}});}
 }
 return requests;
}
