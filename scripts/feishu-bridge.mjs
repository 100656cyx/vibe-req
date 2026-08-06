import { spawn, spawnSync } from "node:child_process";
import { readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const inbox = resolve(root, "public/feishu-inbox.json");
const cli = process.env.LARK_CLI || "lark-cli";
const commandPattern = /(?:新增|创建|记录|收录|总结).{0,8}(?:需求|任务)|(?:需求|任务).{0,8}(?:新增|创建|记录|收录)/;
const stopPattern = /需求已收录|已进入.+需求池|还不能从当前对话/;

const run = (args) => {
  const out = spawnSync(cli, args, { encoding: "utf8" });
  if (out.status !== 0) throw new Error(out.stderr || out.stdout || `lark-cli ${args.join(" ")} failed`);
  return JSON.parse(out.stdout || "{}");
};
const contentText = (message) => {
  try { const v = JSON.parse(message?.body?.content || message?.content || "{}"); return String(v.text || "").replace(/@_user_\d+/g, "").trim(); }
  catch { return String(message?.body?.content || message?.content || "").trim(); }
};
const unwrap = (value) => value?.data?.items || value?.data?.messages || value?.items || value?.messages || [];
const userOnly = (items) => items.filter(x => !["bot", "app"].includes(x?.sender?.sender_type) && contentText(x));
const getContext = (event, current) => {
  const message = event.message || {};
  let items = [];
  if (message.reply_to || message.root_id) {
    items = unwrap(run(["im", "+messages-mget", "--message-ids", [message.reply_to, message.root_id].filter(Boolean).join(",")]));
  } else if (message.thread_id) {
    items = unwrap(run(["im", "+threads-messages-list", "--thread-id", message.thread_id, "--page-size", "50"]));
  } else if (message.chat_id) {
    items = unwrap(run(["im", "+chat-messages-list", "--container-id-type", "chat", "--container-id", message.chat_id, "--page-size", "50", "--sort-type", "ByCreateTimeDesc"]));
  }
  const rows = userOnly(items).sort((a,b) => Number(a.create_time || 0) - Number(b.create_time || 0));
  const recent = []; let last = 0;
  for (const row of rows) {
    const text = contentText(row), time = Number(row.create_time || 0);
    if (last && time - last > 30 * 60 * 1000) recent.length = 0;
    if ((commandPattern.test(text) || stopPattern.test(text)) && recent.length) recent.length = 0;
    recent.push(text); last = time;
  }
  if (!recent.includes(current)) recent.push(current);
  return recent.slice(-12);
};
const keywords = (text) => [...new Set((text.match(/[A-Za-z][A-Za-z0-9+/_-]{2,}|[\u4e00-\u9fff]{2,}/g) || []).flatMap(x => /[\u4e00-\u9fff]/.test(x) ? [...Array(Math.max(0,x.length-1))].map((_,i)=>x.slice(i,i+2)) : [x.toLowerCase()]))];
const grounded = (draft, source) => keywords(`${draft.title} ${draft.impact}`).some(x => keywords(source).includes(x));
const fallback = (context) => {
  const source = context.filter(x => !commandPattern.test(x)).join(" ").trim();
  const clean = source.replace(/@\S+/g, "").replace(/^(有个|我有一个)?需求(是|要|：|:)?/, "").trim();
  return { title: clean.slice(0, 30) || "", impact: clean.slice(0, 120), priority: /紧急|阻塞|P0/i.test(source) ? "P0" : "P1", tag: /CDN|缓存|节点/i.test(source) ? "基础设施" : "飞书需求", dueDate: new Date(Date.now()+14*864e5).toISOString().slice(0,10) };
};
async function parse(context) {
  const source = context.join("\n");
  if (!process.env.AI_API_KEY) return fallback(context);
  const response = await fetch(`${(process.env.AI_BASE_URL || "https://api.deepseek.com/v1").replace(/\/$/,"")}/chat/completions`, { method:"POST", headers:{"content-type":"application/json",authorization:`Bearer ${process.env.AI_API_KEY}`}, body:JSON.stringify({model:process.env.AI_MODEL||"deepseek-chat",temperature:0.1,response_format:{type:"json_object"},messages:[{role:"system",content:"你是产品需求分析师。只根据对话中的用户原话输出 JSON：title, impact, priority(P0/P1/P2), tag, dueDate(YYYY-MM-DD)。不得臆造其他需求；信息不足时 title 为空。"},{role:"user",content:source}]}) });
  if (!response.ok) throw new Error(`model ${response.status}`);
  const data = await response.json();
  const draft = JSON.parse(data.choices?.[0]?.message?.content || "{}");
  return grounded(draft, source) ? draft : { ...draft, title:"" };
}
async function loadInbox(){ try{return JSON.parse(await readFile(inbox,"utf8"))}catch{return {requirements:[],retractedExternalIds:[]}} }
async function saveInbox(data){ const temp=`${inbox}.tmp`; await writeFile(temp,JSON.stringify(data,null,2)); await rename(temp,inbox) }
function reply(messageId, text){ try { run(["im", "+messages-reply", "--message-id", messageId, "--msg-type", "text", "--content", JSON.stringify({text})]); } catch(e){ console.error("reply failed:",e.message) } }
async function handle(raw) {
  const event = raw?.event || raw; const message = event?.message;
  if (!message?.message_id || !["text","post"].includes(message.message_type)) return;
  const text = contentText(message); if (!commandPattern.test(text)) return;
  const data = await loadInbox(); if (data.requirements.some(x=>x.externalId===message.message_id)) return;
  const context = getContext(event, text); let draft;
  try { draft = await parse(context); } catch(e) { console.error(e.message); draft = fallback(context); }
  if (!draft.title || !grounded(draft, context.join("\n"))) { reply(message.message_id,"我还不能从当前对话中准确确定需求。请回复这条消息补充具体需求、目标用户或业务场景，我会结合前文重新整理。"); return; }
  const req = {id:`FS-${message.message_id.slice(-6).toUpperCase()}`,externalId:message.message_id,title:draft.title.slice(0,50),stage:"需求池",priority:["P0","P1","P2"].includes(draft.priority)?draft.priority:"P1",owner:"我",dueDate:/^\d{4}-\d{2}-\d{2}$/.test(draft.dueDate||"")?draft.dueDate:new Date(Date.now()+14*864e5).toISOString().slice(0,10),tag:draft.tag||"飞书需求",impact:draft.impact||"待补充业务价值",source:"飞书",progress:5};
  data.requirements.unshift(req); await saveInbox(data);
  reply(message.message_id,`需求已收录：${req.id}\n${req.title}\n优先级 ${req.priority} · 预期交付 ${req.dueDate}\n已结合当前会话最近 ${context.length} 条用户消息分析。`);
}

console.log("Vibe Req 飞书消息桥已启动");
const child = spawn(cli,["event","consume","im.message.receive_v1","--as","bot"],{stdio:["inherit","pipe","inherit"]});
let buffer="";
child.stdout.on("data",chunk=>{ buffer+=chunk; for(;;){const i=buffer.indexOf("\n");if(i<0)break;const line=buffer.slice(0,i).trim();buffer=buffer.slice(i+1);if(line.startsWith("{"))handle(JSON.parse(line)).catch(console.error)} });
child.on("exit",code=>process.exit(code||0));
