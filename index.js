import "dotenv/config";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const __dirname=path.dirname(fileURLToPath(import.meta.url));
const app=express();
app.use(helmet({contentSecurityPolicy:false}));
app.use(morgan("tiny"));
app.use(express.json({limit:"1mb"}));
app.use(express.static(path.join(__dirname,"..","public")));

const required=["SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY","PAYSTACK_SECRET_KEY","APP_URL"];
const missing=required.filter(k=>!process.env[k]);
const supabase=process.env.SUPABASE_URL&&process.env.SUPABASE_SERVICE_ROLE_KEY
 ? createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}})
 : null;
const paystackSecret=process.env.PAYSTACK_SECRET_KEY;

function ready(req,res,next){
 if(missing.length||!supabase||!paystackSecret) return res.status(503).json({error:"Server setup incomplete. Configure the environment variables in .env."});
 next();
}
function validEmail(v){return typeof v==="string"&&/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)&&v.length<255;}
function safeInt(v,min=1,max=20){return Number.isInteger(v)&&v>=min&&v<=max;}

app.get("/api/health",(req,res)=>res.json({ok:true,configured:missing.length===0,missing}));

// Product catalogue is public. Only active products are exposed.
app.get("/api/products",ready,async(req,res)=>{
 const {data,error}=await supabase.from("products").select("id,name,category,description,price_kobo,preview_url,created_at").eq("active",true).order("created_at",{ascending:false});
 if(error)return res.status(500).json({error:"Could not load products."});
 res.json({products:data});
});

// Initialize Paystack payment on the server. Never trust prices sent by the browser.
app.post("/api/payments/initialize",ready,async(req,res)=>{
 try{
  const {email,items}=req.body||{};
  if(!validEmail(email)||!Array.isArray(items)||items.length<1||items.length>30) return res.status(400).json({error:"Enter a valid email and at least one item."});
  const ids=[...new Set(items.map(x=>String(x.productId||"")))];
  if(ids.some(x=>! /^[0-9a-f-]{10,}$/i.test(x))) return res.status(400).json({error:"Invalid product selection."});
  const quantities=new Map();
  for(const item of items){const id=String(item.productId);const q=Number(item.quantity);if(!safeInt(q,1,10))return res.status(400).json({error:"Invalid quantity."});quantities.set(id,(quantities.get(id)||0)+q);}
  const {data:products,error}=await supabase.from("products").select("id,name,price_kobo,active").in("id",ids).eq("active",true);
  if(error||!products||products.length!==ids.length)return res.status(400).json({error:"One or more products are unavailable."});
  const lineItems=products.map(p=>({product_id:p.id,name:p.name,unit_price_kobo:p.price_kobo,quantity:quantities.get(p.id)}));
  const total=lineItems.reduce((s,x)=>s+x.unit_price_kobo*x.quantity,0);
  if(!Number.isSafeInteger(total)||total<10000||total>100000000)return res.status(400).json({error:"Order total is outside the permitted range."});
  const reference="DP_"+crypto.randomUUID().replaceAll("-","");
  const {data:order,error:orderErr}=await supabase.from("orders").insert({customer_email:email,total_kobo:total,paystack_reference:reference,status:"pending",items:lineItems}).select("id").single();
  if(orderErr)throw orderErr;
  const ps=await fetch("https://api.paystack.co/transaction/initialize",{method:"POST",headers:{"Authorization":`Bearer ${paystackSecret}`,"Content-Type":"application/json"},body:JSON.stringify({email,amount:total,reference,callback_url:`${process.env.APP_URL}/payment-return.html`,metadata:{order_id:order.id,custom_fields:[{display_name:"Order ID",variable_name:"order_id",value:order.id}]}})});
  const payload=await ps.json();
  if(!ps.ok||!payload.status){await supabase.from("orders").update({status:"initialization_failed"}).eq("id",order.id);return res.status(502).json({error:"Payment provider could not initialize the transaction."});}
  res.json({authorization_url:payload.data.authorization_url,reference,order_id:order.id});
 }catch(e){console.error("initialize payment",e);res.status(500).json({error:"Unable to initialize payment."});}
});

// Verify a reference directly with Paystack; never accept browser claims of payment success.
app.get("/api/payments/verify/:reference",ready,async(req,res)=>{
 const reference=req.params.reference;
 if(!/^DP_[a-f0-9]{32}$/i.test(reference))return res.status(400).json({error:"Invalid reference."});
 try{
  const ps=await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,{headers:{Authorization:`Bearer ${paystackSecret}`}});
  const payload=await ps.json();
  if(!ps.ok||!payload.status||payload.data.status!=="success")return res.status(402).json({error:"Payment is not confirmed."});
  const tx=payload.data;
  const {data:order,error}=await supabase.from("orders").select("id,total_kobo,status,customer_email").eq("paystack_reference",reference).single();
  if(error||!order)return res.status(404).json({error:"Order not found."});
  if(tx.amount!==order.total_kobo||tx.currency!=="NGN"||tx.customer.email.toLowerCase()!==order.customer_email.toLowerCase())return res.status(400).json({error:"Transaction details do not match the order."});
  await supabase.rpc("mark_order_paid",{p_reference:reference});
  res.json({status:"success",message:"Payment verified. Use the email supplied at checkout to request your download links."});
 }catch(e){console.error("verify payment",e);res.status(500).json({error:"Could not verify payment."});}
});

// Paystack webhook signature validation. Idempotent DB function handles repeat delivery.
app.post("/api/paystack/webhook",express.raw({type:"application/json"}),async(req,res)=>{
 if(!supabase||!paystackSecret)return res.sendStatus(503);
 const signature=req.headers["x-paystack-signature"];
 const expected=crypto.createHmac("sha512",paystackSecret).update(req.body).digest("hex");
 if(typeof signature!=="string"||signature.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))return res.sendStatus(401);
 try{
  const event=JSON.parse(req.body.toString("utf8"));
  if(event.event==="charge.success"&&event.data?.reference){
   const ref=String(event.data.reference);
   const verify=await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(ref)}`,{headers:{Authorization:`Bearer ${paystackSecret}`}});
   const v=await verify.json();
   if(verify.ok&&v.status&&v.data.status==="success"&&v.data.currency==="NGN"){
    const {data:order}=await supabase.from("orders").select("total_kobo,customer_email").eq("paystack_reference",ref).maybeSingle();
    if(order&&order.total_kobo===v.data.amount&&order.customer_email.toLowerCase()===v.data.customer.email.toLowerCase())await supabase.rpc("mark_order_paid",{p_reference:ref});
   }
  }
  res.sendStatus(200);
 }catch(e){console.error("webhook",e);res.sendStatus(400);}
});

// A buyer can request signed links using the email and reference. Production deployments
// should add email OTP/magic-link verification or authenticated customer accounts.
app.post("/api/orders/download-links",ready,async(req,res)=>{
 const {email,reference}=req.body||{};
 if(!validEmail(email)||typeof reference!=="string")return res.status(400).json({error:"Email and payment reference are required."});
 const {data:order,error}=await supabase.from("orders").select("id,status,customer_email,items").eq("paystack_reference",reference).single();
 if(error||!order||order.status!=="paid"||order.customer_email.toLowerCase()!==email.toLowerCase())return res.status(403).json({error:"No paid order found for those details."});
 const productIds=order.items.map(i=>i.product_id);
 const {data:products}=await supabase.from("products").select("id,name,file_path").in("id",productIds);
 const links=[];
 for(const p of products||[]){
  if(!p.file_path)continue;
  const {data}=await supabase.storage.from("digital-products").createSignedUrl(p.file_path,60*10);
  if(data?.signedUrl)links.push({name:p.name,url:data.signedUrl,expires_in_seconds:600});
 }
 res.json({links});
});

app.get("/payment-return.html",(req,res)=>res.send(`<!doctype html><meta name="viewport" content="width=device-width"><title>Payment return</title><body style="font:16px system-ui;max-width:620px;margin:60px auto;padding:20px"><h1>Checking your payment</h1><p id="msg">Verifying your transaction with Paystack…</p><script>const r=new URLSearchParams(location.search).get("reference")||new URLSearchParams(location.search).get("trxref");if(!r){document.querySelector("#msg").textContent="No payment reference was supplied. Contact support if you were charged."}else fetch("/api/payments/verify/"+encodeURIComponent(r)).then(x=>x.json().then(j=>({ok:x.ok,j}))).then(({ok,j})=>document.querySelector("#msg").textContent=ok?j.message:(j.error||"Payment could not be verified.")).catch(()=>document.querySelector("#msg").textContent="Could not verify payment. Please contact support.");</script></body>`));

app.listen(process.env.PORT||3000,()=>console.log(`DesignPlug server running on ${process.env.PORT||3000}`));
