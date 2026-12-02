const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');
const officeLogs=[];
const ctx = {console:{log(value){officeLogs.push(value);}}, ExcelScript:{SpecialCellType:{formulas:'formulas'},RangeCopyType:{formats:'formats'},SheetVisibility:{veryHidden:'veryHidden'}}};
vm.createContext(ctx);
vm.runInContext(stripTypeScriptTypes(fs.readFileSync('chrome_extension/excel_online_sales_registration_v4.ts','utf8')),ctx);
const receiptReader=vm.runInThisContext(fs.readFileSync('chrome_extension/office_ui.js','utf8').replace('export function officeStep','(function officeStep')+')');
const headers = ['Dato','Initialer','OSE-nr','Cvr nr.','Firmanavn','Telefon',
'Business GO 1000 GB 24+36 mdr.','Business GO 1000 GB 36 mdr. + Hardware',
'Business GO 200 GB 36 mdr.','200 GB MBB + Hardware','1000 GB MBB u. Hardware & m. Hardware',
'Business Go 200 GB 36 mdr. + Hardware','5G FWA 12 mdr. (229)','Business Go 200 GB 24 mdr.',
'Business Go 1000 GB 12 mdr.','200 GB MBB','Business Go 50 GB 24+36 mdr.',
'Business GO 200 GB 12 mdr.','Business GO 1000 GB 0 mdr.','50 GB MBB + Hardware',
'5G FWA 36 mdr. (199)','Business GO 25 GB 36 mdr.','Business GO 50 GB 36 mdr. + Hardware',
'Business GO 50 GB 12 mdr.','Business Go 200 GB 0 mdr.','20 GB MBB','50 GB MBB',
'Truetalk Firma + Agent','Busines GO 50 GB 0 mdr.','Fiber','20 GB MBB + Hardware',
'Business GO DK Only 10 GB 0+36 mdr.','Bemærkninger','Add-on'];

function fixture(customHeaders=headers, initialName='Salg ÆØÅ', inputRows=null) {
  const events=[], sheets={}; let interrupt=null;
  const rows=inputRows || Array.from({length:122},()=>Array(customHeaders.length).fill(''));
  if(!inputRows){rows[0][6]='HA';rows[1]=[...customHeaders];rows[2][0]='06.10.2026';rows[2][2]='existing';
  rows[116][0]=46032;rows[121][0]='06.10.2026';rows[121][2]='existing';}
  const make=(name,data)=>{
    const formats=new Map(), formulas=new Set(), merges=new Set();
    const range=(r,c,h,w)=>({
      getRowIndex:()=>r,getColumnIndex:()=>c,
      getTexts:()=>range(r,c,h,w).getValues().map(row=>row.map(String)),
      getValues:()=>Array.from({length:h},(_,i)=>Array.from({length:w},(_,j)=>data[r+i]?.[c+j]??'')),
      getCell:(i,j)=>range(r+i,c+j,1,1),
      getMergedAreas:()=>Array.from({length:w},(_,j)=>merges.has(`${r},${c+j}`)).some(Boolean)?{}:undefined,
      getSpecialCells:kind=>{assert.equal(kind,'formulas');return Array.from({length:w},(_,j)=>formulas.has(`${r},${c+j}`)).some(Boolean)?{}:undefined;},
      setNumberFormat:f=>{formats.set(`${r},${c}`,f);},
      copyFrom:(from,kind)=>{assert.equal(kind,'formats');events.push({name,r,c,w,copy:from.getRowIndex()});},
      setValues:v=>{ events.push({name,r,c,w,values:JSON.parse(JSON.stringify(v))});
        if(interrupt && interrupt(name,r,v,'before')) throw new Error('interrupted');
        v.forEach((row,i)=>{data[r+i]??=[];row.forEach((x,j)=>data[r+i][c+j]=x)});
        if(interrupt && interrupt(name,r,v,'after')) throw new Error('interrupted');
      }
    });
    return {getName:()=>name,getId:()=>"id:"+name,data,formats,formulas,merges,getRangeByIndexes:range,setVisibility:v=>events.push({name,visibility:v}),
      getUsedRange:()=>{
        let top=Infinity,left=Infinity,bottom=-1,right=-1;
        data.forEach((row,r)=>row.forEach((v,c)=>{if(v!==''&&v!=null){top=Math.min(top,r);left=Math.min(left,c);bottom=Math.max(bottom,r);right=Math.max(right,c);}}));
        return bottom<0?undefined:range(top,left,bottom-top+1,right-left+1);
      }};
  };
  sheets[initialName]=make(initialName,rows);let active=initialName;
  return {rows,events,sheets,interrupt:fn=>interrupt=fn,
    select:n=>active=n,addSaleSheet:n=>sheets[n]=make(n,fixture().rows),
    workbook:{getActiveWorksheet:()=>sheets[active],getWorksheet:n=>sheets[n],addWorksheet:n=>sheets[n]=make(n,[])}};
}
const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const payload={worksheetName:'Salg ÆØÅ',registrationId:uid(1),requestId:uid(2),date:'07.10.2026',sellerInitials:'TEST',orderNumber:'BISS',cvrNumber:'00123456',companyName:'=FAKE',phoneNumber:'00112233',note:'ÆØÅ',items:[{key:'mobil_25gb_36',quantity:8},{key:'til_datakort',productName:'Datakort',quantity:2}]};
function readConsoleReceipt(p, logs) {
  const nodes=logs.map(line=>({textContent:'Oplysninger: '+line}));
  const scriptTitle={textContent:'ProviTrackerSalesRegistrationV4',children:[],getAttribute:()=>null};
  global.location={origin:'https://fa000000043.mro1cdnstorage.public.onecdn.static.microsoft',pathname:'/index.html'};
  global.document={querySelectorAll:selector=>selector==='[role="listitem"]'?nodes:[scriptTitle],querySelector:()=>null,
    body:{textContent:'ProviTrackerSalesRegistrationV4'}};
  try {return receiptReader('receipt',JSON.stringify(p));}
  finally {delete global.document;delete global.location;}
}
const run=(f,p=payload)=>{
  officeLogs.length=0;
  const summary=JSON.parse(ctx.main(f.workbook,JSON.stringify(p)));
  return summary.mailParts?readConsoleReceipt(p,officeLogs)?.receipt:summary;
};
let f=fixture();run(f,{isTest:true,requestId:uid(3)});assert.equal(f.events.length,0);assert.equal(Object.keys(f.sheets).length,1);
let old=JSON.stringify(f.rows.slice(3));const receipt=run(f);assert.equal(receipt.row,123);assert.equal(receipt.registrationId,payload.registrationId);assert.equal(receipt.requestId,payload.requestId);
assert.deepEqual(f.rows[2],f.rows[122]);assert.equal(JSON.stringify(f.rows.slice(3,122)),old);assert.equal(f.rows[122][21],8);assert.equal(f.rows[122][33],2);assert.match(f.rows[122][32],/Datakort x2/);
assert.deepEqual(f.events.filter(e=>e.name==='Salg ÆØÅ'&&e.values).map(e=>e.r),[2,122]);
assert.equal(run(f).status,'already_registered');assert.equal(f.rows.length,123);
run(f,{...payload,registrationId:uid(4)});assert.equal(f.rows.length,124,'same OSE may be a separate real sale');
const preview=JSON.stringify(f.rows[2]);run(f);assert.equal(JSON.stringify(f.rows[2]),preview,'retry completed old sale must not reset latest preview');
assert.throws(()=>run(f,{...payload,phoneNumber:'different'}),/ændret/);
f=fixture();run(f,{...payload,date:'02.11.2026'});assert.equal(f.rows[122][0],Date.UTC(2026,10,1)/86400000+25569);assert(f.rows[122].slice(1).every(v=>v===''));assert.deepEqual(f.rows[2],f.rows[123]);
assert.equal(f.sheets['Salg ÆØÅ'].formats.get('122,0'),'dd.mm.yyyy');assert(f.events.some(e=>e.r===122&&e.copy===116));assert(f.events.some(e=>e.r===123&&e.copy===2));
run(f,{...payload,date:'02.11.2026'});assert.equal(f.rows.length,124);
run(f,{...payload,registrationId:uid(5),date:'03.11.2026'});assert.equal(f.rows.length,125,'one month marker only');
run(f,{...payload,registrationId:uid(6),date:'04.01.2027'});assert.equal(f.rows[125][0],Date.UTC(2027,0,1)/86400000+25569);assert.equal(f.rows.length,127);
for(const p of [{...payload,date:'01.09.2026'},{...payload,date:'31.11.2026'},{...payload,registrationId:'BISS'}, {...payload,items:[{key:'unknown',quantity:1}]}]) {f=fixture();assert.throws(()=>run(f,p));assert.equal(f.events.length,0);}
f=fixture([...headers,'Custom formula']);
assert.equal(run(f,{isTest:true}).status,'checked');assert.equal(f.events.length,0);
f.rows[2][34]=48;f.sheets['Salg ÆØÅ'].formulas.add('2,34');
run(f);assert.equal(f.rows[2][34],48);assert(f.events.filter(e=>e.name==='Salg ÆØÅ'&&e.values).every(e=>e.c+e.w<=34));
// Reservation and completed archive survive interruptions, without a second row.
for(const [row,when] of [[2,'before'],[122,'after'],[123,'before'],[123,'after']]) {
 f=fixture();let once=true;f.interrupt((name,r,v,phase)=>name==='Salg ÆØÅ'&&r===row&&phase===when&&once?(once=false,true):false);
 assert.throws(()=>run(f,{...payload,date:'02.11.2026'}),/interrupted/);f.interrupt(null);
 run(f,{...payload,date:'02.11.2026'});assert.equal(f.rows.length,124);assert.equal(f.rows.filter(r=>r[2]==='BISS').length,2,'preview + one history row');
}
f=fixture();f.interrupt((name,r,v,phase)=>name==='Salg ÆØÅ'&&r===122&&phase==='before');assert.throws(()=>run(f),/interrupted/);f.interrupt(null);f.rows[122]=['manual'];const before=JSON.stringify(f.rows[2]);assert.throws(()=>run(f),/ændret/);assert.equal(JSON.stringify(f.rows[2]),before);
const repo=fs.readFileSync('repository.h','utf8');const catalog=repo.slice(repo.indexOf('void seedProducts()'),repo.indexOf('bool migrateProductCatalog()'));
for(const match of catalog.matchAll(/\{"([^"]+)",/g)) {f=fixture();assert.equal(run(f,{...payload,items:[{key:match[1],quantity:1}]}).status,'registered',match[1]);}
// Different selected names, layout rejection, retargeting and stable journal IDs.
f=fixture();assert.equal(run(f,{isTest:true}).worksheetName,'Salg ÆØÅ');assert.equal(f.events.length,0);
f.addSaleSheet('November');f.select('November');const previous=JSON.stringify(f.rows);
assert.equal(run(f,{...payload,worksheetName:'November'}).worksheetName,'November');assert.equal(JSON.stringify(f.rows),previous,'other sheets must remain unchanged');
const beforeEvents=f.events.length;f.select('Salg ÆØÅ');assert.throws(()=>run(f),/anden arkfane/);assert.equal(f.events.length,beforeEvents,'same UUID cannot create a second sale on another sheet');
f=fixture();f.workbook.addWorksheet('Summary');f.select('Summary');assert.throws(()=>run(f,{...payload,worksheetName:'Summary'}),/tomt/);assert.equal(f.events.length,0);
f=fixture();assert.throws(()=>run(f,{...payload,worksheetName:'Missing'}),/skiftet/);assert.equal(f.events.length,0);
f=fixture();run(f);const saved=f.sheets['Salg ÆØÅ'];delete f.sheets['Salg ÆØÅ'];f.sheets.Renamed=saved;saved.getName=()=> 'Renamed';f.select('Renamed');assert.equal(run(f,{...payload,worksheetName:'Renamed'}).status,'already_registered','stable sheet ID survives rename');
// Existing V3 journals are interpreted as belonging to Ark1, never another tab.
const legacy={...ctx};vm.createContext(legacy);vm.runInContext(stripTypeScriptTypes(fs.readFileSync('chrome_extension/excel_online_sales_registration_v3.ts','utf8')),legacy);
f=fixture(headers,'Ark1');legacy.main(f.workbook,JSON.stringify(payload));assert.equal(run(f,{...payload,worksheetName:'Ark1'}).status,'already_registered');
f.addSaleSheet('Other');f.select('Other');const legacyBefore=f.events.length;assert.throws(()=>run(f,{...payload,worksheetName:'Other'}),/anden arkfane/);assert.equal(f.events.length,legacyBefore);
console.log('V4: active worksheet, layout validation, worksheet switch/rename, V3 journal compatibility, preview-first, archive, month/year rollover, styles, recovery and catalog checks passed.');

// Legacy layout: C is a worksheet class label only. The actual product is resolved
// by name even with reordered metadata, unknown fields, and no unrelated products.
const legacyRows=()=>[
  [], [], [,,,,,,,, 'C'],
  [,, 'OSE', 'Telefonnummer', 'Firma', 'Total', 'CVR', 'Sælgerinitialer', '25 GB 36 mdr.', 'Salgsdato', 'Noter'],
  [,, 'PREVIEW', '', '', 99, '', '', 1, '02.10.2026', ''],
  [,, '', '', '', 0],
  [,, '', '', '', 0, '', '', '', 46300],
  [,, 'HISTORY', '', '', 14, '', '', 2, '10.10.2026'],
  [,, '', '', '', 44],
  [,, '', '', '', 45]
];
const older=()=>{const f=fixture(headers,'Salg ÆØÅ',legacyRows());for(const i of [4,5,7,8,9])f.sheets['Salg ÆØÅ'].formulas.add(`${i},5`);return f;};
const legacyPayload={...payload,items:[{key:'mobil_25gb_36',quantity:3}],date:'02.11.2026'};
f=older();const oldHistory=JSON.stringify(f.rows[7]);
assert.equal(run(f,{isTest:true}).status,'checked');assert.equal(f.events.length,0);
assert.equal(run(f,legacyPayload).row,10);
assert.equal(f.rows[2][8],'C');assert.equal(f.rows[4][8],3);assert.equal(f.rows[9][8],3);
assert.equal(f.rows[9][2],'BISS');assert.equal(f.rows[4][5],99);assert.equal(f.rows[8][5],44);assert.equal(f.rows[9][5],45);
assert.equal(f.rows[8][9],Date.UTC(2026,10,1)/86400000+25569);assert.equal(JSON.stringify(f.rows[7]),oldHistory);
assert(f.events.filter(e=>e.name==='Salg ÆØÅ'&&(e.values||e.copy!=null)).every(e=>e.c>5||e.c+e.w<=5));
assert.equal(run(f,legacyPayload).status,'already_registered');assert.equal(f.rows.length,10);
run(f,{...legacyPayload,registrationId:uid(88)});assert.equal(f.rows[10][8],3);assert.equal(f.rows[10][9],legacyPayload.date);
f=older();assert.throws(()=>run(f,{...legacyPayload,items:[{key:'mobil_25gb_36',quantity:1},{key:'mobil_25gb_36_hw',quantity:1}]}),/findes ikke/);assert.equal(f.events.length,0);
f=older();assert.throws(()=>run(f,{...legacyPayload,items:[{key:'mobil_50gb_36_term',quantity:1}]}),/mangler en kolonne/);assert.equal(f.events.length,0);
f=older();f.rows[3][11]='Business GO 25 GB 36 mdr.';
assert.throws(()=>run(f,legacyPayload),/flere mulige kolonner|ingen entydige/);assert.equal(f.events.length,0);
for(const [field,row,col] of [['formulas',4,8],['merges',8,9],['formulas',9,8]]) {
  f=older();f.sheets['Salg ÆØÅ'][field].add(`${row},${col}`);assert.throws(()=>run(f,legacyPayload),/formel eller en flettet/);assert.equal(f.events.length,0);
}
f=older();f.rows[5][2]='ANOTHER';assert.throws(()=>run(f,legacyPayload),/adskillelse/);assert.equal(f.events.length,0);
f=older();f.rows[9][6]='manual data';assert.throws(()=>run(f,legacyPayload),/allerede data/);assert.equal(f.events.length,0);
f=older();f.rows[3][10]='';assert.throws(()=>run(f,legacyPayload),/bemærkningskolonne/);assert.equal(f.events.length,0);
f=older();f.rows[3][10]='';assert.equal(run(f,{...legacyPayload,note:''}).status,'registered');
f=older();let once=true;f.interrupt((name,r,v,phase)=>name==='Salg ÆØÅ'&&r===9&&phase==='after'&&once?(once=false,true):false);
assert.throws(()=>run(f,legacyPayload),/interrupted/);f.interrupt(null);
assert.equal(run(f,legacyPayload).status,'registered');assert.equal(f.rows[9][8],3);assert.equal(f.rows.length,10);
f=older();once=true;f.interrupt((name,r,v,phase)=>name==='Salg ÆØÅ'&&r===9&&phase==='after'&&once?(once=false,true):false);
assert.throws(()=>run(f,legacyPayload),/interrupted/);f.interrupt(null);f.rows[3][8]='';f.rows[3][11]='25 GB 36 mdr.';
const writes=f.events.length;assert.throws(()=>run(f,legacyPayload),/kolonner er ændret/);assert.equal(f.events.length,writes);
console.log('V4: shifted legacy C layout, write-free validation, formulas and extra columns, missing products, ambiguous layouts, month rollover, and interrupted sparse writes passed.');

// Mail uses the two heading rows and the verified archive of this registration.
ctx.ExcelScript.BorderIndex={edgeTop:'top',edgeRight:'right',edgeBottom:'bottom',edgeLeft:'left'};
function mailFormats(f){
 const sheet=f.sheets['Salg ÆØÅ'],base=sheet.getRangeByIndexes;
 sheet.getRangeByIndexes=(r,c,h,w)=>({...base(r,c,h,w),getFormat:()=>({
  getRowHeight:()=>r===1?144:16,getColumnWidth:()=>c===4?180:48,getHorizontalAlignment:()=>r===1?"Center":"General",getVerticalAlignment:()=>"Center",
  getFill:()=>({getColor:()=>r===1?'#92D050':'#FFFFFF'}),
  getFont:()=>({getName:()=> 'Aptos',getColor:()=> '#000000',getSize:()=>12,getBold:()=>r===0}),
  getRangeBorder:()=>({getStyle:()=> 'Continuous',getColor:()=> '#000000'})
 })});return f;
}
f=mailFormats(fixture());
let mailed=run(f,{...payload,includeMail:true,companyName:'A < B & "quoted"'});
assert.equal(mailed.mail.registrationId,payload.registrationId);assert.equal(mailed.mail.row,123);
assert.equal((mailed.mail.html.match(/<tr>/g)||[]).length,3);assert.equal((mailed.mail.html.match(/<td /g)||[]).length,headers.length*3);
assert.match(mailed.mail.html,/A &lt; B &amp; &quot;quoted&quot;/);assert.match(mailed.mail.html,/background-color:#92D050/);assert.match(mailed.mail.html,/Business GO 25 GB 36 mdr\./);
run(f,{...payload,registrationId:uid(70),companyName:'A LATER SALE'});
mailed=run(f,{...payload,includeMail:true,companyName:'A < B & "quoted"'});
assert.equal(mailed.status,'already_registered');assert(!mailed.mail.html.includes('A LATER SALE'));assert.equal(f.rows.length,124);
f=fixture();mailed=run(f,{...payload,includeMail:true});assert.equal(mailed.status,'registered');assert.match(mailed.mail.html,/<td>Business GO 25 GB 36 mdr\.<\/td>/);
f=mailFormats(fixture());mailed=run(f,{isTest:true,includeMail:true});assert.equal(mailed.mail,undefined);assert.equal(f.events.length,0);
f=mailFormats(older());f.rows[2][5]='Custom private heading';f.rows[9][5]='Unrelated cell';
mailed=run(f,{...legacyPayload,includeMail:true});
assert.equal(mailed.row,10);assert.equal(mailed.mail.row,10);
assert.match(mailed.mail.text.split('\n')[0],/\bC\b/);
assert.match(mailed.mail.text.split('\n')[1],/25 GB 36 mdr\./);
assert.match(mailed.mail.text.split('\n')[2],/BISS/);
assert.doesNotMatch(mailed.mail.html,/Custom private heading|Unrelated cell|Total/);
assert.equal(f.rows[2][8],'C');
const shiftedMail=mailed.mail;
f=mailFormats(fixture());f.rows.shift();
mailed=run(f,{...payload,includeMail:true});
assert.match(mailed.mail.html,/<tr>(<td><\/td>){34}<\/tr>/);
assert(officeLogs.length>2);
assert(officeLogs.every(line=>line.length<5000));
assert.equal(readConsoleReceipt({...payload,includeMail:true},officeLogs.slice(1)),null,'partial mail must not reach Outlook');
assert.equal(readConsoleReceipt({...payload,requestId:uid(705)},officeLogs),null,'reject the preceding order receipt');
assert.equal(readConsoleReceipt(payload,[...officeLogs].reverse()).receipt.mail.html,mailed.mail.html);
console.log('Mail snapshot: exact heading/sale rows, bounded Office output, verified reassembly, HTML escaping, colours and formatting fallback passed.');
if(process.argv.includes('--outlook-fixture')){
 f=mailFormats(fixture());
 const currentMail=run(f,{...payload,includeMail:true,orderNumber:'TEST-ONLY',companyName:'A & B <SAFE>'}).mail;
 console.log(JSON.stringify({currentMail,shiftedMail}));
}
