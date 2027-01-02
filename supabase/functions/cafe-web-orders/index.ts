import { canCourierViewOrder } from "./courier-access.mjs";
const ORG="a11b0000-0000-4000-8000-000000000001";
const BASE=(Deno.env.get("SUPABASE_URL")||"").replace(/\/$/,"");
function key(n:string){const r=Deno.env.get(n)||"";try{const v=JSON.parse(r);if(typeof v?.default==="string")return v.default;const a=Object.values(v||{}).find(x=>typeof x==="string");return typeof a==="string"?a:""}catch{return r}}
const PUB=key("SUPABASE_PUBLISHABLE_KEYS")||Deno.env.get("SUPABASE_ANON_KEY")||"";
const SECRET=key("SUPABASE_SECRET_KEYS")||Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const CORS={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"apikey, authorization, content-type, x-client-info","Access-Control-Max-Age":"86400","Vary":"Origin"};
function res(d:unknown,s=200){return new Response(JSON.stringify(d),{status:s,headers:{...CORS,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}})}
function hex(b:Uint8Array){return Array.from(b,x=>x.toString(16).padStart(2,"0")).join("")}
function b64(b:Uint8Array){let s="";for(const x of b)s+=String.fromCharCode(x);return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"")}
async function hash(s:string){return hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))))}
async function mac(s:string){const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign"]);return new Uint8Array(await crypto.subtle.sign("HMAC",k,new TextEncoder().encode(s)))}
function phone(v:any){let p=String(v||"").replace(/\D/g,"");if(p.startsWith("0020"))p=p.slice(2);if(p.startsWith("20"))return p;if(p.startsWith("0")&&p.length===11)return "2"+p;return p}
function branchName(b:string){return b==="KAFR_EL_ARAB"?"كفر العرب":"الشروق 2"}
async function admin(path:string,init:RequestInit={}){const h=new Headers(init.headers||{});h.set("apikey",SECRET);if(init.body&&!h.has("Content-Type"))h.set("Content-Type","application/json");const r=await fetch(BASE+path,{...init,headers:h});const t=await r.text();let d:any=null;try{d=t?JSON.parse(t):null}catch{d={}}if(!r.ok){console.error("cafe web orders backend",r.status,t.slice(0,400));throw new Error("تعذر الاتصال بخادم الكافيه ("+r.status+").")}return d}
async function identity(req:Request){const m=(req.headers.get("authorization")||"").match(/^Bearer\s+(.+)$/i);if(!m)throw new Error("يلزم تسجيل دخول الموظف.");const r=await fetch(BASE+"/auth/v1/user",{headers:{apikey:PUB,Authorization:"Bearer "+m[1]}});if(!r.ok)throw new Error("جلسة الموظف منتهية أو غير صالحة.");const u=await r.json();if(!u?.id)throw new Error("تعذر التحقق من هوية الموظف.");return {id:String(u.id),token:m[1]}}
async function memberships(uid:string){const q=new URLSearchParams({select:"branch_code,role,active,employee_key,display_name",org_id:"eq."+ORG,user_id:"eq."+uid,active:"eq.true",limit:"20"});const a=await admin("/rest/v1/cafe_memberships?"+q);if(!Array.isArray(a)||!a.length)throw new Error("لا توجد عضوية نشطة لهذا الحساب في الكافيه.");return a}
function memberFor(ms:any[],b:string){return ms.find(m=>m.active===true&&((m.role==="owner"&&m.branch_code==="*")||(["manager","cashier","kitchen","delivery"].includes(m.role)&&m.branch_code===b)))||null}
async function orderById(id:string){const q=new URLSearchParams({select:"*",id:"eq."+id,org_id:"eq."+ORG,limit:"1"});const a=await admin("/rest/v1/cafe_web_orders?"+q);return Array.isArray(a)?a[0]||null:null}
async function changeOrder(o:any,patch:any,status:string,by:string){const q=new URLSearchParams({id:"eq."+o.id,org_id:"eq."+ORG,branch_code:"eq."+o.branch_code,status:"eq."+status});const ev=Array.isArray(o.events)?o.events.slice(-29):[];ev.push({status:patch.status||status,at:new Date().toISOString(),by});const a=await admin("/rest/v1/cafe_web_orders?"+q,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({...patch,events:ev,updated_at:new Date().toISOString()})});if(!Array.isArray(a)||!a.length)throw new Error("تغيرت حالة الطلب بواسطة موظف آخر. حدّث القائمة أولًا.")}
async function invoicesForBranch(branch:string){const q=new URLSearchParams({select:"record_key,payload,updated_at",org_id:"eq."+ORG,branch_code:"eq."+branch,entity:"eq.invoices",deleted:"eq.false",order:"updated_at.desc",limit:"150"});const a=await admin("/rest/v1/cafe_sync_records?"+q);return Array.isArray(a)?a:[]}
function matchInvoiceForOrder(rows:any[],o:any){return rows.find(x=>String(x.payload?.note||"").includes(o.order_no))||null}
async function invoiceFor(o:any){return matchInvoiceForOrder(await invoicesForBranch(o.branch_code),o)}

async function readOwnerSettings(){
 const q=new URLSearchParams({select:"payload",org_id:"eq."+ORG,branch_code:"eq.GLOBAL",entity:"eq.settings",record_key:"eq.app-settings",deleted:"eq.false",limit:"1"});
 const rows=await admin("/rest/v1/cafe_sync_records?"+q);
 return Array.isArray(rows)?rows[0]?.payload||{}:{};
}
async function deliveryConfig(branchCode:string){
 const settings=await readOwnerSettings();
 const deliveryTaxMode=String(settings.deliveryFeeTaxMode||"unconfirmed");
 let deliveryZones:any[]=[];
 if(["KAFR_EL_ARAB","EL_SHOROUK_2"].includes(branchCode)){
  const q=new URLSearchParams({select:"record_key,payload",org_id:"eq."+ORG,branch_code:"eq."+branchCode,entity:"eq.deliveryZones",deleted:"eq.false",order:"record_key.asc",limit:"100"});
  const rows=await admin("/rest/v1/cafe_sync_records?"+q);
  deliveryZones=(Array.isArray(rows)?rows:[]).map((row:any)=>{
   const fee=Number(row.payload?.fee),name=String(row.payload?.name||"").trim();
   return {id:String(row.record_key),name,fee,eta_minutes:Number(row.payload?.etaMinutes)||45,active:row.payload?.active!==false};
  }).filter((z:any)=>z.active&&z.id.length>=2&&z.name.length>=2&&Number.isFinite(z.fee)&&z.fee>=0&&z.fee<=5000);
 }
 const enabled=settings.deliveryEnabled===true&&["excluded","taxable"].includes(deliveryTaxMode)&&deliveryZones.length>0;
 return {enabled,deliveryZones,deliveryTaxMode,settings};
}
async function orderServiceStatus(b:any={}){
 const settings=await readOwnerSettings();
 const enabled=settings.webOrdersEnabled===true&&settings.taxSettingsConfirmed===true;
 const serviceRate=Number(settings.service||0),taxRate=Number(settings.tax||0);
 if(!Number.isFinite(serviceRate)||!Number.isFinite(taxRate)||serviceRate<0||serviceRate>20||taxRate<0||taxRate>20)throw new Error("تعذر قراءة إعدادات الرسوم والضريبة.");
 const requestedBranch=String(b.branch_code||"");
 const branch=requestedBranch==="EL_SHOUROUK_2"?"EL_SHOROUK_2":requestedBranch;
 const delivery=await deliveryConfig(branch);
 const supportedOrderTypes=["pickup",...(delivery.enabled?["delivery"]:[])];
 const supportedPaymentMethods=["cash_at_pickup","card_at_pickup","wallet_at_pickup",...(delivery.enabled?["cash_on_delivery"]:[])];
 return res({
  ok:true,enabled,service_rate:serviceRate,tax_rate:taxRate,
  supported_order_types:supportedOrderTypes,supported_payment_methods:supportedPaymentMethods,
  delivery_enabled:delivery.enabled,delivery_zones:delivery.deliveryZones,
  delivery_fee_tax_mode:delivery.enabled?delivery.deliveryTaxMode:"unconfirmed",
  reason:enabled?null:"الطلبات الإلكترونية متوقفة حتى اعتماد نسب الرسوم والضريبة وتفعيلها من إعدادات المالك."
 });
}
async function webOrdersEnabled(){
 const settings=await readOwnerSettings();
 return settings.webOrdersEnabled===true&&settings.taxSettingsConfirmed===true;
}
async function create(b:any){
 if(!(await webOrdersEnabled()))return res({ok:false,error:"الطلبات الإلكترونية متوقفة مؤقتًا حتى اعتماد إعدادات الخدمة والضريبة واختبار التشغيل."},423);
 const branch=String(b.branch_code||"");if(!["KAFR_EL_ARAB","EL_SHOUROUK_2","EL_SHOROUK_2"].includes(branch))return res({ok:false,error:"اختر فرعًا صحيحًا."},400);
 const branchCode=branch==="EL_SHOUROUK_2"?"EL_SHOROUK_2":branch;
 const orderType=String(b.order_type||"pickup");if(!["pickup","delivery"].includes(orderType))return res({ok:false,error:"نوع الطلب غير متاح."},400);
 const name=String(b.customer_name||"").trim(),p=phone(b.phone),note=String(b.note||"").trim().slice(0,500),pay=String(b.payment_method||"cash_at_pickup"),idem=String(b.idempotency_key||"");
 if(name.length<2||name.length>80)return res({ok:false,error:"راجع اسم العميل."},400);
 if(!/^201[0125][0-9]{8}$/.test(p))return res({ok:false,error:"أدخل رقم موبايل مصري صحيحًا."},400);
 if(!/^[a-f0-9-]{32,36}$/i.test(idem))return res({ok:false,error:"تعذر تأكيد الطلب؛ أعد المحاولة."},400);
 let deliveryZoneId="",deliveryAddress="",deliveryLatitude:number|null=null,deliveryLongitude:number|null=null;
 if(orderType==="delivery"){
  const delivery=await deliveryConfig(branchCode);
  if(!delivery.enabled)return res({ok:false,error:"التوصيل غير مفعّل لهذا الفرع أو لم تُعتمد إعداداته."},423);
  deliveryZoneId=String(b.delivery_zone_id||"").trim();
  deliveryAddress=String(b.delivery_address||"").trim();
  if(deliveryAddress.length<8||deliveryAddress.length>400)return res({ok:false,error:"أدخل عنوان توصيل واضحًا من 8 إلى 400 حرف."},400);
  if(!delivery.deliveryZones.some((zone:any)=>zone.id===deliveryZoneId))return res({ok:false,error:"منطقة التوصيل غير متاحة لهذا الفرع."},400);
  if(pay!=="cash_on_delivery")return res({ok:false,error:"التوصيل متاح حاليًا بالدفع النقدي عند الاستلام فقط."},400);
  const lat=b.delivery_latitude===null||b.delivery_latitude===undefined||b.delivery_latitude===""?null:Number(b.delivery_latitude);
  const lng=b.delivery_longitude===null||b.delivery_longitude===undefined||b.delivery_longitude===""?null:Number(b.delivery_longitude);
  if((lat===null)!==(lng===null)||(lat!==null&&(!Number.isFinite(lat)||lat < -90||lat>90||!Number.isFinite(lng)||lng < -180||lng>180)))return res({ok:false,error:"إحداثيات موقع التوصيل غير صحيحة."},400);
  deliveryLatitude=lat;deliveryLongitude=lng;
 }else if(!["cash_at_pickup","card_at_pickup","wallet_at_pickup"].includes(pay))return res({ok:false,error:"طريقة الدفع غير متاحة للاستلام من الفرع."},400);
 if(!Array.isArray(b.items)||b.items.length<1||b.items.length>40)return res({ok:false,error:"السلة فارغة أو غير صالحة."},400);
 const items=b.items.map((x:any)=>({id:String(x?.id||"").slice(0,80),qty:Number(x?.qty),sugar:String(x?.sugar||"عادي")}));
 if(items.some((x:any)=>!x.id||!Number.isInteger(x.qty)||x.qty<1||x.qty>20))return res({ok:false,error:"راجع الأصناف والكميات."},400);
 const token=b64(await mac("tracking|"+ORG+"|"+branchCode+"|"+idem)),tokenHash=await hash(token),phoneHash=hex(await mac("phone|"+ORG+"|"+p));
 const d=await admin("/rest/v1/rpc/cafe_web_create_order_internal",{method:"POST",body:JSON.stringify({p_branch_code:branchCode,p_customer_name:name,p_phone:p,p_phone_hash:phoneHash,p_note:note,p_items:items,p_payment_method:pay,p_idempotency_key:idem,p_tracking_token_hash:tokenHash,p_order_type:orderType,p_delivery_zone_id:deliveryZoneId,p_delivery_address:deliveryAddress,p_delivery_latitude:deliveryLatitude,p_delivery_longitude:deliveryLongitude})});
 if(!d?.ok||!d.order_no)throw new Error("لم يتم حفظ الطلب بصورة صحيحة.");
 return res({ok:true,order_no:d.order_no,branch_code:branchCode,status:d.status,order_type:d.order_type||orderType,delivery_zone_id:d.delivery_zone_id||null,delivery_fee:Number(d.delivery_fee||0),items:d.items||[],subtotal:Number(d.subtotal),service_rate:Number(d.service_rate),service_amount:Number(d.service_amount),tax_rate:Number(d.tax_rate),tax_amount:Number(d.tax_amount),total:Number(d.total),created_at:d.created_at,tracking_token:token},201)
}
async function track(b:any){
 const no=String(b.order_no||"").trim(),token=String(b.tracking_token||"").trim();if(!/^WEB-(KA|SH)-[0-9]{6}$/.test(no)||token.length<20||token.length>100)return res({ok:false,error:"رقم الطلب أو رمز التتبع غير صحيح."},400);
 const q=new URLSearchParams({select:"id,branch_code,order_no,items,subtotal,service_amount,tax_amount,total,order_type,delivery_zone_id,delivery_fee,payment_method,status,created_at,events",org_id:"eq."+ORG,order_no:"eq."+no,tracking_token_hash:"eq."+await hash(token),limit:"1"});
 const a=await admin("/rest/v1/cafe_web_orders?"+q),o=Array.isArray(a)?a[0]:null;if(!o)return res({ok:false,error:"لم نعثر على طلب مطابق."},404);
 const inv=await invoiceFor(o);let status=o.status,label=o.status==="cancelled"?"تم إلغاء الطلب":o.status==="collected"?"تم استلام الطلب — شكرًا لزيارتك":o.status==="sent_to_pos"?(o.order_type==="delivery"?"تم إرسال طلب التوصيل إلى الفرع":"تم إرسال طلبك للكاشير لتجهيزه"):"تم استلام طلبك — بانتظار تأكيد الفرع";
 if(inv){
  const k=String(inv.payload?.kitchenStatus||"جديد"),deliveryStatus=String(inv.payload?.deliveryStatus||"");
  if(o.order_type==="delivery"&&deliveryStatus==="تم تعيين مندوب"){status="assigned";label="تم تعيين مندوب لطلبك"}
  else if(o.order_type==="delivery"&&deliveryStatus==="استلم المندوب الطلب"){status="assigned";label="استلم المندوب طلبك"}
  else if(o.order_type==="delivery"&&deliveryStatus==="قيد التوصيل"){status="out_for_delivery";label="طلبك في الطريق"}
  else if(o.order_type==="delivery"&&deliveryStatus==="تم التسليم"){status="delivered";label="تم توصيل طلبك بنجاح"}
  else if(o.order_type==="delivery"&&deliveryStatus==="تعذر التسليم"){status="delivery_issue";label="تعذر تسليم الطلب؛ الفرع يتابع الحالة"}
  else if(o.order_type==="delivery"&&deliveryStatus==="عاد للفرع"){status="returned";label="عاد الطلب إلى الفرع؛ يرجى التواصل مع الفرع"}
  else if(k==="قيد التحضير"){status="preparing";label="طلبك قيد التحضير"}
  else if(k==="جاهز"){status="ready";label=o.order_type==="delivery"?"تم تجهيز طلبك؛ جاري إسناده للمندوب":"طلبك جاهز للاستلام من الفرع"}
  else if(k==="تم التسليم"){status="delivered";label=o.order_type==="delivery"?"تم توصيل طلبك بنجاح":"تم تسليم الطلب من المطبخ"}
 }
 return res({ok:true,order_no:o.order_no,branch_code:o.branch_code,branch_name:branchName(o.branch_code),order_type:o.order_type||"pickup",delivery_zone_id:o.delivery_zone_id||null,delivery_fee:Number(o.delivery_fee||0),items:o.items,subtotal:Number(o.subtotal),service_amount:Number(o.service_amount),tax_amount:Number(o.tax_amount),total:Number(o.total),status,status_label:label,created_at:o.created_at,events:o.events||[]})
}
async function listStaff(req:Request,b:any){
 const u=await identity(req),ms=await memberships(u.id),filter=String(b.branch_code||"");
 const m=ms.find(x=>x.active===true&&x.role==="owner")||ms.find(x=>x.active===true&&["manager","cashier","kitchen"].includes(x.role)&&(!filter||x.branch_code===filter))||ms.find(x=>x.active===true&&x.role==="delivery"&&(!filter||x.branch_code===filter));
 if(!m)return res({ok:false,error:"هذه الشاشة متاحة للمالك ومدير الفرع والكاشير والمطبخ والمندوب المرتبط بفرعه."},403);
 if(m.role==="delivery"&&(!m.employee_key||!m.branch_code||filter&&filter!==m.branch_code))return res({ok:false,error:"حساب المندوب غير مرتبط بملف موظف نشط في هذا الفرع."},403);
 const branches=m.role==="owner"&&m.branch_code==="*"?(filter?[filter]:["KAFR_EL_ARAB","EL_SHOROUK_2"]):[m.branch_code];if(branches.some(x=>!["KAFR_EL_ARAB","EL_SHOROUK_2"].includes(x)))return res({ok:false,error:"فرع غير صحيح."},400);
 let all:any[]=[];for(const branch of branches){if(m.role!=="owner"&&!memberFor(ms,branch))continue;const q=new URLSearchParams({select:"id,branch_code,order_no,customer_name,phone,note,items,subtotal,service_amount,tax_amount,total,order_type,delivery_zone_id,delivery_address,delivery_fee,delivery_latitude,delivery_longitude,payment_method,status,created_at,sent_to_pos_at",org_id:"eq."+ORG,branch_code:"eq."+branch,order:"created_at.desc",limit:"100"});const a=await admin("/rest/v1/cafe_web_orders?"+q);if(Array.isArray(a))all.push(...a)}
 if(m.role==="delivery"){
  const eligible=all.filter(o=>o.order_type==="delivery"&&o.status==="sent_to_pos"&&o.branch_code===m.branch_code);
  const invoiceRows=eligible.length?await invoicesForBranch(m.branch_code):[];
  all=eligible.filter(o=>{const invoice=matchInvoiceForOrder(invoiceRows,o);return invoice&&canCourierViewOrder(o,invoice,m)});
 }
 all.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
 return res({ok:true,role:m.role,branches,orders:all.slice(0,100).map(o=>({...o,phone:m.role==="kitchen"?"":o.phone,delivery_address:m.role==="kitchen"?"":o.delivery_address,delivery_latitude:m.role==="kitchen"?null:o.delivery_latitude,delivery_longitude:m.role==="kitchen"?null:o.delivery_longitude,delivery_fee:m.role==="kitchen"?null:Number(o.delivery_fee||0),branch_name:branchName(o.branch_code)}))})
}
async function staffAction(req:Request,b:any){
 const u=await identity(req),ms=await memberships(u.id),id=String(b.order_id||"");if(!/^[0-9a-f-]{36}$/i.test(id))return res({ok:false,error:"رقم الطلب غير صالح."},400);
 const o=await orderById(id);if(!o)return res({ok:false,error:"الطلب غير موجود."},404);const m=memberFor(ms,o.branch_code);if(!m)return res({ok:false,error:"ليس لديك صلاحية لهذا الفرع."},403);
 const action=String(b.action||"");
 if(action==="send_to_pos"){
  if(!["owner","manager","cashier"].includes(m.role))return res({ok:false,error:"الإرسال إلى الكاشير غير مسموح لهذا الدور."},403);
  if(o.status==="sent_to_pos")return res({ok:true,already_sent:true,order_no:o.order_no});
  if(o.status!=="pending")return res({ok:false,error:"الطلب لم يعد منتظرًا."},409);
  const payload={id:o.order_no,createdAt:o.created_at,updatedAt:new Date().toISOString(),branch:branchName(o.branch_code),customer:o.customer_name,phone:o.phone,payment:o.order_type==="delivery"?"نقدًا عند التوصيل":"عند الاستلام",orderType:o.order_type==="delivery"?"توصيل":"تيك أواي",tableId:"",kitchenStatus:"جديد",deliveryAddress:o.delivery_address||"",deliveryFee:Number(o.delivery_fee||0),deliveryZoneId:o.delivery_zone_id||"",deliveryLatitude:o.delivery_latitude??null,deliveryLongitude:o.delivery_longitude??null,deliveryRider:"",couponCode:"",appliedCoupon:null,discount:0,note:("طلب موقع إلكتروني "+o.order_no+". "+String(o.note||"")).slice(0,480),items:o.items,estimatedTotal:Number(o.total)};
  const row={org_id:ORG,branch_code:o.branch_code,entity:"heldOrders",record_key:o.order_no,payload,deleted:false,updated_by:u.id,updated_at:new Date().toISOString()};
  const q=new URLSearchParams({on_conflict:"org_id,branch_code,entity,record_key"});
  const r=await fetch(BASE+"/rest/v1/cafe_sync_records?"+q,{method:"POST",headers:{apikey:PUB,Authorization:"Bearer "+u.token,"Content-Type":"application/json",Prefer:"resolution=ignore-duplicates,return=representation"},body:JSON.stringify(row)});
  if(!r.ok){console.error("held order staging rejected",r.status,(await r.text()).slice(0,400));return res({ok:false,error:"تعذر إرسال الطلب إلى POS. تحقق من حساب الموظف والفرع."},502)}
  await changeOrder(o,{status:"sent_to_pos",pos_held_order_id:o.order_no,sent_to_pos_at:new Date().toISOString()},"pending",m.display_name||m.role);
  return res({ok:true,order_no:o.order_no,message:"تم إرسال الطلب إلى الطلبات المعلّقة في نظام الكاشير."})
 }
 if(action==="cancel"){
  if(!["owner","manager","cashier"].includes(m.role))return res({ok:false,error:"إلغاء الطلب غير مسموح لهذا الدور."},403);if(o.status!=="pending")return res({ok:false,error:"لا يمكن إلغاء الطلب بعد إرساله إلى POS."},409);
  await changeOrder(o,{status:"cancelled",cancelled_at:new Date().toISOString()},"pending",m.display_name||m.role);return res({ok:true,order_no:o.order_no})
 }
 if(action==="collect"){
  if(m.role!=="owner")return res({ok:false,error:"إغلاق الطلب متاح لحساب المالك فقط."},403);if(o.status!=="sent_to_pos")return res({ok:false,error:"يجب إرسال الطلب إلى POS أولًا."},409);
  const inv=await invoiceFor(o),k=String(inv?.payload?.kitchenStatus||""),total=Number(inv?.payload?.total||0),paid=Number(inv?.payload?.paidAmount??inv?.payload?.paid??(inv?.payload?.paymentStatus==="unpaid"?0:total));
  if(!inv||!["جاهز","تم التسليم"].includes(k))return res({ok:false,error:"لا يمكن إغلاق الطلب قبل ظهوره جاهزًا في شاشة المطبخ."},409);
  if(o.order_type==="delivery"&&String(inv.payload?.deliveryStatus||"")!=="تم التسليم")return res({ok:false,error:"يجب تأكيد تسليم المندوب للطلب قبل إغلاقه."},409);
  if(inv.payload?.paymentStatus!=="paid"||paid+0.004<total)return res({ok:false,error:"الطلب جاهز، لكن يجب تسجيل التحصيل بالكامل في POS أولًا."},409);
  await changeOrder(o,{status:"collected",collected_at:new Date().toISOString()},"sent_to_pos",m.display_name||m.role);return res({ok:true,order_no:o.order_no})
 }
 return res({ok:false,error:"إجراء غير معروف."},400)
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{status:200,headers:CORS});
 if(req.method!=="POST")return res({ok:false,error:"Method not allowed"},405);
 if(!BASE||!PUB||!SECRET)return res({ok:false,error:"Server configuration is incomplete"},503);
 if(req.headers.get("apikey")!==PUB)return res({ok:false,error:"Unauthorized"},401);
 let b:any;try{b=await req.json()}catch{return res({ok:false,error:"Invalid JSON"},400)}
 try{const a=String(b?.action||"");if(a==="status")return await orderServiceStatus(b);if(a==="create")return await create(b);if(a==="track")return await track(b);if(a==="staff_list")return await listStaff(req,b);if(["send_to_pos","cancel","collect"].includes(a))return await staffAction(req,b);return res({ok:false,error:"Unknown action"},400)}
 catch(e){
  const m=e instanceof Error?e.message:"Unexpected error";
  console.error("cafe-web-orders",m);
  if(/جلسة الموظف|دخول الموظف|هوية الموظف|عضوية نشطة|صلاحية لهذا الفرع/.test(m))return res({ok:false,error:m.slice(0,220)},403);
  if(/Online order activation|not enabled by the owner|tax treatment has not been confirmed|selected delivery zone is unavailable/.test(m))return res({ok:false,error:"الطلبات أو التوصيل غير مفعّل بعد أو أن إعدادات المنطقة والرسوم لم تُعتمد."},423);
  if(/Invalid|Unsupported|must contain|between 1 and 40|limit reached|already used|cannot contain|are required|currently support/.test(m))return res({ok:false,error:"بيانات الطلب غير صالحة أو تجاوزت حدود الاستخدام. راجع البيانات وحاول مرة أخرى."},400);
  return res({ok:false,error:"حدث خطأ داخلي أثناء معالجة الطلب. لم يتم تأكيد تسجيله."},500);
 }
});