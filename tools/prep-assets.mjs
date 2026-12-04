#!/usr/bin/env node
/**
 * prep-assets.mjs — 100bcards.com 离线单文件 HTML → Android assets/index.html
 *
 * 保字节原则：全集以 latin1(1 char === 1 byte) 读写，只在 ASCII 片段层做增删，
 * 绝不解码/重编码中文、base64 字体或任何内联数据。
 *
 * 修改 1: 删 GTM 注入块（注释 + gtm.js script + dataLayer/gtag 内联块 + End 注释 + 可选 noscript iframe）
 * 修改 2: 删 Cloudflare Insights beacon.min.js 整行
 * 修改 3: 在 </body> 之前注入
 *         - <script id="native-bridge">  保存卡图到相册
 *         - <script id="app-tweaks">     设置面板：跳过市场等待 / 高帧率渲染 / 存档导出导入
 *
 * 结束时用双指针逐字节校验：除上述编辑外，输出与源文件完全一致。
 *
 * 用法: node prep-assets.mjs [--src <path>] [--out <path>]
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'C:\\Windows\\System32\\config\\systemprofile\\Documents\\deepseek-harness\\default-workspace';
const argv = process.argv.slice(2);
const argOf = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};

const SRC = argOf('--src', path.join(ROOT, '100b', 'index_utf8.html'));
const OUT = argOf('--out', path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'index.html'));

const BIN = 'latin1';
const GTM_START_COMMENT = '<!-- Google Tag Manager -->';
const GTM_END_COMMENT = '<!-- End Google Tag Manager -->';
const GTM_NOSCRIPT = 'googletagmanager.com/ns.html';
const CF_MARKER = 'static.cloudflareinsights.com/beacon.min.js';
const BODY_CLOSE = '</body>';

// 模板里含中文，必须把 UTF-8 字节序列转成 latin1 视角的字符串再拼接，
// 否则 Buffer.from(outDoc,'latin1') 会把每个汉字截断成 1 字节。
let NATIVE_BRIDGE = Buffer.from(`<script id="native-bridge">
(function(){
  try{
    if(window.__nativeBridgeInstalled)return; window.__nativeBridgeInstalled=true;
    function toDataUrl(data){ return new Promise(function(res){ if(typeof data==="string")return res(data); var fr=new FileReader(); fr.onload=function(){res(fr.result)}; fr.onerror=function(){res(null)}; fr.readAsDataURL(data); }); }
    function nativeSave(filename,data){ return toDataUrl(data).then(function(url){ if(url&&window.AndroidBridge&&window.AndroidBridge.saveImage){ try{ window.AndroidBridge.saveImage(url, filename||"card.png"); return true }catch(e){} } return false }) }
    window.claude = { use: function(name){ if(name!=="downloads") return Promise.resolve(null); return Promise.resolve({ save: function(o){ return nativeSave(o&&o.filename, o&&o.data).then(function(ok){ if(!ok) throw new Error("save unavailable"); return {ok:true} }) } }) } };
    document.addEventListener("contextmenu", function(e){ var t=e.target; if(t&&t.tagName==="IMG"&&t.src&&t.src.indexOf("data:image")===0){ e.preventDefault(); nativeSave("card.png", t.src); } }, true);
    try{ if(window.AndroidBridge&&window.AndroidBridge.onReady) window.AndroidBridge.onReady(); }catch(e){}
  }catch(e){}
})();
</script>
<script id="app-tweaks">
(function(){
  try{
    if(window.__appTweaksInstalled)return; window.__appTweaksInstalled=true;
    var KEY="100b-tweaks", SAVE_KEY="human-archive-pixel-2";
    var realNow=Date.now.bind(Date);
    var state={skipMarket:false, perf:true, dark:false, wide:true};
    try{
      var raw=JSON.parse(localStorage.getItem(KEY)||"{}");
      if(raw&&typeof raw==="object"){
        if(typeof raw.skipMarket==="boolean")state.skipMarket=raw.skipMarket;
        if(typeof raw.perf==="boolean")state.perf=raw.perf;
        if(typeof raw.dark==="boolean")state.dark=raw.dark;
        if(typeof raw.wide==="boolean")state.wide=raw.wide;
      }
    }catch(e){}
    var STEP=15*60*1000, warp=0;
    // 市场的一切时间读取都走 Date.now()（货架 15 分钟一刷、免费基础包 5 分钟冷却），
    // 所以只对 Date.now 加偏移就能"跳过等待"，抽卡概率与存档结构完全不受影响。
    Date.now=function(){return realNow()+warp;};
    function persist(){try{localStorage.setItem(KEY,JSON.stringify(state));}catch(e){}}
    function bump(){warp+=STEP;}

    // 货架进度：只有把当前这 6 个包全领完，才允许推进时间。
    // 领取时游戏会 storeSave()，所以 localStorage 里的 claimed 是实时的。
    function marketProgress(){
      try{
        var s=JSON.parse(localStorage.getItem(SAVE_KEY)||"null");
        var m=s&&s.market;
        if(!m) return {offers:0, claimed:0, cleared:true, unknown:true};
        var offers=(m.offers||[]).length||0;
        var claimed=(m.claimed||[]).length||0;
        if(!offers) return {offers:0, claimed:0, cleared:true, unknown:true};
        return {offers:offers, claimed:claimed, cleared:claimed>=offers, unknown:false};
      }catch(e){ return {offers:0, claimed:0, cleared:true, unknown:true}; }
    }

    // 市场区域内的点击（领卡、点领取按钮）永不弹提示。
    function inMarket(e){
      try{
        var t=e&&e.target;
        if(!t||!t.closest)return false;
        return !!(t.closest("#marketView")||t.closest("#marketButton"));
      }catch(err){return false;}
    }

    var lastNudge=0;
    document.addEventListener("click",function(e){
      if(!state.skipMarket)return;
      var p=marketProgress();
      if(!p.cleared){
        if(inMarket(e))return;
        var t=realNow();
        if(t-lastNudge>6000){
          lastNudge=t;
          say("还剩 "+(p.offers-p.claimed)+" 包");
        }
        return;
      }
      bump();
    },true);

    /* ---------------- 轻提示 ---------------- */
    function say(msg){
      try{
        var d=document.getElementById("tweakToast");
        if(!d){
          d=document.createElement("div");
          d.id="tweakToast";
          d.style.cssText="position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:99999;max-width:86vw;padding:10px 14px;border-radius:12px;background:#1d1a2b;color:#f2e7cf;font-size:13px;line-height:1.4;box-shadow:0 8px 24px #000a;border:1px solid #e6c27a55;pointer-events:none;opacity:0;transition:opacity .2s";
          document.body.appendChild(d);
        }
        d.textContent=msg;
        d.style.opacity="1";
        clearTimeout(d.__t);
        d.__t=setTimeout(function(){d.style.opacity="0";},2600);
      }catch(e){}
    }

    /* ---------------- 渲染性能 ---------------- */
    // 高帧率模式：动画元素升到独立合成层、砍掉最贵的模糊与重绘、
    // 装饰性无限动画静态化、长列表跳过屏外绘制。
    /* 旧的内联 PERF_CSS 已废弃：权威样式在 tools/perf-120.css（静态注入 #perf-style-120）。
       这里保持空数组，只为了让 perfApply() 继续负责 toggle html.perf 类。 */
    var PERF_CSS=[];

    function perfApply(){
      try{
        var el=document.documentElement;
        if(!el)return;
        el.classList.toggle("perf", !!state.perf);
        var st=document.getElementById("perf-style");
        if(!state.perf){ if(st&&st.parentNode)st.parentNode.removeChild(st); return; }
        if(!st){
          st=document.createElement("style");
          st.id="perf-style";
          st.textContent=PERF_CSS;
          (document.head||document.documentElement).appendChild(st);
        }
      }catch(e){}
    }

    /* ---------------- 主题 / 布局 ---------------- */
    // 颜色与宽度全部交给 tools/theme.css 里的 html.dark / html.wide 规则，
    // 这里只负责把类挂到 documentElement 上，关掉时切走即可。
    function applyTheme(){
      try{
        var el=document.documentElement;
        if(!el||!el.classList)return;
        el.classList.toggle("dark",!!state.dark);
        el.classList.toggle("wide",!!state.wide);
      }catch(e){}
    }

    /* ---------------- 存档导出 / 导入 ---------------- */
    function stamp(){
      var d=new Date();
      function p(n){return (n<10?"0":"")+n;}
      return d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+"-"+p(d.getHours())+p(d.getMinutes());
    }
    function readSave(){ try{return localStorage.getItem(SAVE_KEY)}catch(e){return null} }

    function copyText(text){
      try{
        if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(text); return true; }
      }catch(e){}
      try{
        var a=document.createElement("textarea");
        a.value=text; a.style.cssText="position:fixed;top:-1000px;opacity:0";
        document.body.appendChild(a); a.select();
        var ok=document.execCommand("copy"); a.parentNode.removeChild(a);
        return ok;
      }catch(e){ return false; }
    }

    function exportSave(){
      var raw=readSave();
      if(!raw){ say("无存档"); return; }
      var payload=JSON.stringify({
        app:"1-in-100-billion", format:1,
        exportedAt:new Date().toISOString(),
        device:(navigator.userAgent||"").slice(0,120),
        save:raw
      });
      var name="100bcards-save-"+stamp()+".json";
      try{
        if(window.AndroidBridge&&window.AndroidBridge.saveText){
          window.AndroidBridge.saveText(payload,name);
          copyText(payload);
          say("已导出");
          return;
        }
      }catch(e){}
      var ok=copyText(payload);
      try{
        var a=document.createElement("a");
        a.href="data:application/json;charset=utf-8,"+encodeURIComponent(payload);
        a.download=name;
        document.body.appendChild(a); a.click(); a.parentNode.removeChild(a);
      }catch(e){}
      say(ok?"已导出":"已导出");
    }

    // 兼容三种输入：本 App 导出的包装 JSON / 裸存档 JSON / base64
    function parseSave(text){
      var t=(text||"").trim();
      if(!t) return null;
      try{
        var o=JSON.parse(t);
        if(o&&typeof o==="object"&&typeof o.save==="string") t=o.save;
      }catch(e){}
      if(!/^\\s*\\{/.test(t)){
        try{ t=decodeURIComponent(escape(atob(t))); }catch(e){}
      }
      try{
        var s=JSON.parse(t);
        if(s&&typeof s==="object"&&s.keys!==undefined) return JSON.stringify(s);
      }catch(e){}
      return null;
    }

    function importSave(text){
      var clean=parseSave(text);
      if(!clean){ say("存档无效"); return false; }
      try{
        localStorage.setItem(SAVE_KEY,clean);
      }catch(e){ say("存档写入失败"); return false; }
      say("已导入");
      setTimeout(function(){try{location.reload();}catch(e){}},400);
      return true;
    }

    window.__onPickFile=function(name,text){
      if(!text){ say("读取失败"); return; }
      if(importSave(text)) return;
      say("存档无效");
    };

    /* ---------------- 自定义卡牌 ---------------- */
    // 卡牌身份在游戏里就是 personKey = id + ":" + age，直接往存档 keys 里塞即可；
    // nameOverrides 只被显示层读取，不改游戏数值。
    var cardOpen=false;
    function esc(s){
      return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }
    function saveRead(){
      try{
        var s=JSON.parse(localStorage.getItem(SAVE_KEY)||"null");
        if(!s||typeof s!=="object")return null;
        if(!s.keys||typeof s.keys.length!=="number")return null;
        return s;
      }catch(e){ return null; }
    }
    function saveWrite(s){
      try{ localStorage.setItem(SAVE_KEY,JSON.stringify(s)); return true; }catch(e){ return false; }
    }
    function reloadSoon(){
      setTimeout(function(){try{location.reload();}catch(e){}},300);
    }
    // 下拉框：只列前 100 张，文本 = key，有自定义名时补在后面
    function pickOpts(){
      var s;
      try{ s=JSON.parse(localStorage.getItem(SAVE_KEY)||"null"); }catch(e){ s=null; }
      var keys=(s&&s.keys&&typeof s.keys.length==="number")?s.keys:[];
      var ov=(s&&s.nameOverrides&&typeof s.nameOverrides==="object")?s.nameOverrides:{};
      var out="",n=Math.min(keys.length,100);
      for(var i=0;i<n;i++){
        var k=String(keys[i]);
        out+='<option value="'+esc(k)+'">'+esc(k)+(ov[k]?" · "+esc(ov[k]):"")+"</option>";
      }
      if(!out) out='<option value="">（暂无卡牌）</option>';
      return out;
    }
    function addCard(){
      var idEl=document.getElementById("twCardId"), ageEl=document.getElementById("twCardAge");
      var idTxt=String((idEl&&idEl.value)||"").trim();
      var ageTxt=String((ageEl&&ageEl.value)||"").trim();
      if(!/^\\d{1,12}$/.test(idTxt)){ say("ID 无效"); return; }
      var id=parseInt(idTxt,10);
      if(!(id>=1&&id<=100000000000)){ say("ID 无效"); return; }
      var age;
      if(ageTxt===""){
        age=Math.floor(Math.random()*1465);
      }else{
        if(!/^\\d{1,4}$/.test(ageTxt)){ say("年龄无效"); return; }
        age=parseInt(ageTxt,10);
        if(!(age>=0&&age<=1464)){ say("年龄无效"); return; }
      }
      var s=saveRead();
      if(!s){ say("无存档"); return; }
      var key=id+":"+age;
      for(var i=0;i<s.keys.length;i++){ if(String(s.keys[i])===key){ say("已有此卡"); return; } }
      s.keys.push(key);
      if(!saveWrite(s)){ say("存档写入失败"); return; }
      say("已添加");
      reloadSoon();
    }
    function renameCard(){
      var sel=document.getElementById("twCardPick"), inp=document.getElementById("twCardName");
      var key=String((sel&&sel.value)||"").trim();
      var name=String((inp&&inp.value)||"").trim();
      if(!key){ say("无存档"); return; }
      if(name.length>20){ say("名字太长"); return; }
      var s=saveRead();
      if(!s){ say("无存档"); return; }
      if(!s.nameOverrides||typeof s.nameOverrides!=="object") s.nameOverrides={};
      s.nameOverrides[key]=name;
      if(!saveWrite(s)){ say("存档写入失败"); return; }
      say("已改名");
      reloadSoon();
    }

    /* ---------------- 设置面板 ---------------- */
    function row(inner){ return '<div class="share-actions">'+inner+'</div>'; }
    function panel(){
      var d=document.getElementById("dialog"),t=document.getElementById("dialogTitle"),b=document.getElementById("dialogBody");
      if(!d||!t||!b)return;
      t.textContent="设置";
      // 面板会整体重绘，先把卡牌输入框里正在编辑的内容存下来，重绘后填回
      var keepCard={};
      ["twCardId","twCardAge","twCardName","twCardPick"].forEach(function(id){
        var el=document.getElementById(id);
        if(el&&typeof el.value==="string") keepCard[id]=el.value;
      });
      b.innerHTML=
        '<p class="share-sub">领完货架 6 包后点击即可刷新</p>'
        +row('<button type="button" class="claim" id="twSkip">'+(state.skipMarket?"市场冷却（已关闭）":"市场冷却（已开启）")+'</button>')
        +row('<button type="button" class="claim" id="twNow">刷新市场</button>')
        +row('<button type="button" class="claim" id="twPerf">'+(state.perf?"高帧率模式（已开启）":"高帧率模式（已关闭）")+'</button>')
        +row('<button type="button" class="claim" id="twDark">'+(state.dark?"深色模式（已开启）":"深色模式（已关闭）")+'</button>')
        +row('<button type="button" class="claim" id="twWide">'+(state.wide?"全宽显示（已开启）":"全宽显示（已关闭）")+'</button>')
        +'<p class="share-note" id="twCardHead">自定义卡牌 '+(cardOpen?"▾":"▸")+'</p>'
        +'<div id="twCardBox" style="margin:8px 0 4px;'+(cardOpen?"":"display:none")+'">'
        +  '<p class="share-note">按 ID 添加</p>'
        +  row('<input class="gift-input" id="twCardId" type="number" inputmode="numeric" placeholder="卡牌 ID" style="flex:1;min-width:0">'
        +      '<input class="gift-input" id="twCardAge" type="number" inputmode="numeric" placeholder="年龄 留空随机" style="width:38%">')
        +  row('<button type="button" class="claim" id="twAddCard">添加此卡</button>')
        +  '<p class="share-note">给卡改名</p>'
        +  row('<select class="gift-input" id="twCardPick" style="flex:1;min-width:0">'+pickOpts()+'</select>'
        +      '<input class="gift-input" id="twCardName" type="text" maxlength="20" placeholder="新名字" style="width:38%">')
        +  row('<button type="button" class="claim" id="twRename">改名</button>')
        +  '<p class="share-sub">ID 1–100000000000，年龄按月（0–1464）</p>'
        +  '<p class="share-sub">改名只影响显示</p>'
        +'</div>'
        +'<p class="share-note">存档备份</p>'
        +row('<button type="button" class="claim" id="twExport">导出存档</button>')
        +row('<button type="button" class="claim" id="twImport">导入存档</button>')
        +'<div id="twImportBox" style="display:none;margin:8px 0 4px">'
        +  '<textarea class="gift-input" id="twText" rows="4" placeholder="粘贴备份 JSON 或 base64" style="width:100%;min-height:88px"></textarea>'
        +  row('<button type="button" class="claim" id="twPick">从文件选择…</button>'
        +      '<button type="button" class="claim" id="twApply">确认导入</button>')
        +'</div>';

      Object.keys(keepCard).forEach(function(id){
        var el=document.getElementById(id);
        if(el) el.value=keepCard[id];
      });

      if(!d.open){try{d.showModal();}catch(e){try{d.setAttribute("open","");}catch(e2){}}}

      function on(id,fn){
        var el=document.getElementById(id);
        if(el)el.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();fn();});
      }
      on("twSkip",function(){
        state.skipMarket=!state.skipMarket;
        if(!state.skipMarket)warp=0;
        persist(); panel();
      });
      on("twNow",function(){ bump(); say("已刷新"); panel(); });
      on("twPerf",function(){
        state.perf=!state.perf; persist(); perfApply();
        say(state.perf?"高帧率开":"高帧率关");
        panel();
      });
      on("twDark",function(){
        state.dark=!state.dark; persist(); applyTheme();
        say(state.dark?"深色开":"深色关");
        panel();
      });
      on("twWide",function(){
        state.wide=!state.wide; persist(); applyTheme();
        say(state.wide?"全宽开":"全宽关");
        panel();
      });
      on("twCardHead",function(){
        cardOpen=!cardOpen;
        var box=document.getElementById("twCardBox");
        if(box) box.style.display=cardOpen?"block":"none";
        else panel();
      });
      on("twAddCard",function(){ addCard(); });
      on("twRename",function(){ renameCard(); });
      on("twExport",function(){ exportSave(); });      on("twImport",function(){
        var box=document.getElementById("twImportBox");
        if(box) box.style.display = box.style.display==="none" ? "block" : "none";
      });
      on("twPick",function(){
        try{
          if(window.AndroidBridge&&window.AndroidBridge.pickFile){ window.AndroidBridge.pickFile("__onPickFile"); return; }
        }catch(e){}
        var input=document.createElement("input");
        input.type="file"; input.accept=".json,application/json,text/plain";
        input.onchange=function(){
          var f=input.files&&input.files[0];
          if(!f)return;
          var fr=new FileReader();
          fr.onload=function(){ window.__onPickFile(f.name,String(fr.result)); };
          fr.readAsText(f);
        };
        input.click();
      });
      on("twApply",function(){
        var ta=document.getElementById("twText");
        if(!ta||!ta.value.trim()){ say("先粘贴"); return; }
        importSave(ta.value);
      });
    }

    function gear(){
      return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.1"/><path d="M12 2.6v2.6M12 18.8v2.6M4.35 4.35l1.84 1.84M17.81 17.81l1.84 1.84M2.6 12h2.6M18.8 12h2.6M4.35 19.65l1.84-1.84M17.81 6.19l1.84-1.84"/></svg>';
    }

    function attach(btn){
      btn.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();panel();});
      return btn;
    }

    // 入口优先放在底部「ⓘ / 语言」那一排（那里一定可见）；放不下就退化成右上角悬浮按钮。
    function mount(){
      if(document.getElementById("tweakButton"))return;
      var host=document.querySelector("#sharedDock .home-foot .foot-left")
            || document.querySelector(".home-foot .foot-left")
            || document.querySelector(".foot-left");
      var about=document.getElementById("aboutButton");
      var btn=document.createElement("button");
      btn.type="button";
      btn.id="tweakButton";
      btn.setAttribute("aria-label","设置");
      btn.title="设置";
      btn.innerHTML=gear();
      attach(btn);
      if(host){
        btn.className=about?about.className:"about-button";
        host.appendChild(btn);
      }else{
        // 兜底也只放在左下区域：先挂到 .home-foot，再不行挂到 .shared-dock 里，不做右上角悬浮
        var foot=document.querySelector(".home-foot")||document.querySelector("#sharedDock");
        if(foot){
          btn.className=about?about.className:"about-button";
          foot.appendChild(btn);
        }
      }
    }

    // 首屏引导阶段容器可能是空的/隐藏的，之后几秒内再挂一次；不做右上角悬浮按钮
    function retryMount(){
      mount();
    }


    perfApply();
    applyTheme();
    if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",retryMount);else retryMount(); perfApply(); applyTheme();
    setTimeout(retryMount,1200);
    setTimeout(retryMount,3000);setTimeout(retryMount,6000);
  }catch(e){}
})();
</script>
<style id="perf-style-120">__PERF_120_CSS__</style>
<style id="theme-css">__THEME_CSS__</style>
`, 'utf8').toString('latin1');

// 把 tools/perf-120.css 原样塞进 <style id="perf-style-120">。
// 该文件里所有规则都以 html.perf 开头，关掉高帧率模式时自然失效，不需要 JS 参与；
// 走 style 标签也避免了把 CSS 塞进 JS 字符串时被模板字符串的转义规则吃掉。
const PERF_120_PATH = path.join(ROOT, 'tools', 'perf-120.css');
let PERF_120_CSS = '';
if (fs.existsSync(PERF_120_PATH)) {
  PERF_120_CSS = fs.readFileSync(PERF_120_PATH, 'utf8').replace(/<\/style>/gi, '');
}
NATIVE_BRIDGE = NATIVE_BRIDGE.replace(
  '__PERF_120_CSS__',
  Buffer.from(PERF_120_CSS, 'utf8').toString('latin1')
);

// 颜色/宽度主题：tools/theme.css 由另一条线产出，可能还不存在，缺失时占位替换成空串，
// 保证深色/全宽两个开关在没有样式表时也只是「无效果」，不会抛错。
const THEME_PATH = path.join(ROOT, 'tools', 'theme.css');
let THEME_CSS = '';
if (fs.existsSync(THEME_PATH)) {
  THEME_CSS = fs.readFileSync(THEME_PATH, 'utf8').replace(/<\/style>/gi, '');
}
NATIVE_BRIDGE = NATIVE_BRIDGE.replace(
  '__THEME_CSS__',
  () => Buffer.from(THEME_CSS, 'utf8').toString('latin1')
);
if (NATIVE_BRIDGE.includes('__THEME_CSS__')) throw new Error('assert: __THEME_CSS__ placeholder not replaced');

/* ------------------------------------------------------------- 行区间工具 */

const lineStartAt = (s, idx) => s.lastIndexOf('\n', idx - 1) + 1;
const lineEndInclNewline = (s, idx) => {
  const nl = s.indexOf('\n', idx);
  return nl === -1 ? s.length : nl + 1;
};

/* ------------------------------------------------------------------- 读取 */

const srcBytes = fs.readFileSync(SRC);
let src = srcBytes.toString(BIN);

if (srcBytes[0] === 0xef && srcBytes[1] === 0xbb && srcBytes[2] === 0xbf) {
  src = src.slice(3); // 不计入产物；极少见，记录在报告
  var hadBom = true;
} else {
  var hadBom = false;
}

/* ------------------------------------------------- 1) GTM 块（源坐标） */

const removals = [];

{
  const sIdx = src.indexOf(GTM_START_COMMENT);
  const eIdx = src.indexOf(GTM_END_COMMENT);
  if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
    const start = lineStartAt(src, sIdx);
    let end = lineEndInclNewline(src, eIdx);
    const nsIdx = src.indexOf(GTM_NOSCRIPT, end);
    if (nsIdx !== -1 && nsIdx - end < 400) {
      const nsClose = src.indexOf('</noscript>', nsIdx);
      if (nsClose !== -1 && nsClose - end < 800) end = lineEndInclNewline(src, nsClose);
    }
    removals.push({ kind: 'remove-gtm', start, end, text: src.slice(start, end) });
  }
}

/* ------------------------------------- 2) Cloudflare Insights 整行（源坐标） */

{
  const idx = src.indexOf(CF_MARKER);
  if (idx !== -1) {
    const start = lineStartAt(src, idx);
    const end = lineEndInclNewline(src, idx);
    removals.push({ kind: 'remove-cloudflare-insights', start, end, text: src.slice(start, end) });
  }
}

removals.sort((a, b) => a.start - b.start);

/* -------------------------------------------- 3) 注入点（源坐标，</body> 之前） */

const bodyIdx = src.lastIndexOf(BODY_CLOSE);
if (bodyIdx === -1) throw new Error('</body> not found; refuse to guess inject point');
const injectAtSrc = bodyIdx;

/* ------------------------------ 3.5) 渲染核心：早启动注入 + 游戏源码补丁 ---- */

const toLatin1 = (s) => Buffer.from(String(s), 'utf8').toString(BIN);

// 统一的「编辑」模型：删除、插入、替换都是 {start, end, text}，按 start 排序一次重建。
// 这样保真校验可以换成「按内容逐条比对」，比原来的双指针走位更严格（能发现长度变化）。
const edits = removals.map((r) => ({
  kind: r.kind,
  start: r.start,
  end: r.end,
  text: '',
  expect: src.slice(r.start, r.end),
}));

// (a) 早启动：<head> 末尾塞 render-core.js（必须在游戏脚本之前定义 window.__R）
const RENDER_CORE_PATH = path.join(ROOT, 'tools', 'render-core.js');
let RENDER_CORE = '';
if (fs.existsSync(RENDER_CORE_PATH)) {
  RENDER_CORE = fs.readFileSync(RENDER_CORE_PATH, 'utf8')
    .replace(/<\/script>/gi, '<\\/script>');
}
const headIdx = src.indexOf('</head>');
if (headIdx === -1) throw new Error('</head> not found');
if (RENDER_CORE) {
  const tag = '<script id="render-core">\n' + RENDER_CORE + '\n</script>\n';
  edits.push({
    kind: 'inject-render-core',
    start: headIdx,
    end: headIdx,
    text: toLatin1(tag),
    expect: '',
  });
}

// (b) 源码补丁：按 patch 表对游戏脚本做精确替换，每条必须唯一命中
const PATCH_PATH = path.join(ROOT, 'tools', 'game-patches.json');
const patchReport = [];
if (fs.existsSync(PATCH_PATH)) {
  const spec = JSON.parse(fs.readFileSync(PATCH_PATH, 'utf8'));
  for (const p of spec.patches || []) {
    const find = p.find;
    const hits = src.split(find).length - 1;
    const want = p.expect == null ? 1 : p.expect;
    if (hits !== want) {
      throw new Error(
        `game-patch "${p.id}" 命中 ${hits} 次，期望 ${want} 次；拒绝生成可能已损坏的包。\n` +
          `片段头部: ${JSON.stringify(find.slice(0, 80))}`
      );
    }
    let from = 0;
    for (let n = 0; n < want; n++) {
      const at = src.indexOf(find, from);
      edits.push({
        kind: 'game-patch:' + p.id,
        start: at,
        end: at + find.length,
        text: toLatin1(p.replace),
        expect: find,
      });
      from = at + find.length;
    }
    patchReport.push({ id: p.id, hits, why: p.why || '' });
  }
}

// (c) 原生桥 + 主题样式：</body> 之前
edits.push({
  kind: 'inject-native-bridge',
  start: injectAtSrc,
  end: injectAtSrc,
  text: NATIVE_BRIDGE,
  expect: '',
});

/* ----------------------------------------------------------- 组装输出文本 */

edits.sort((a, b) => a.start - b.start || a.end - b.end);
for (let i = 1; i < edits.length; i++) {
  const prev = edits[i - 1];
  const cur = edits[i];
  if (cur.start < prev.end) {
    throw new Error(`编辑区间重叠: ${prev.kind} [${prev.start},${prev.end}) 与 ${cur.kind} [${cur.start},${cur.end})`);
  }
}

let outDoc = '';
let cursor = 0;
for (const e of edits) {
  if (e.start < cursor) throw new Error('编辑顺序错乱: ' + e.kind);
  // 内容校验：这一区间在原文里必须真的是 expect 那串
  const actual = src.slice(e.start, e.end);
  if (actual !== e.expect) {
    throw new Error(
      `内容校验失败 @${e.kind}: 期望 ${JSON.stringify(e.expect.slice(0, 60))} 实得 ${JSON.stringify(actual.slice(0, 60))}`
    );
  }
  outDoc += src.slice(cursor, e.start) + e.text;
  cursor = e.end;
}
outDoc += src.slice(cursor);

const injectedBytes = edits.reduce((n, e) => n + (e.text.length - (e.end - e.start)), 0);

/* --------------------------------------- 保真校验（独立于组装，按内容比对） */

{
  // 独立做法：不看 edits 的顺序，而是把 outDoc 按「最长的未编辑区间」反推回原文，
  // 再断言反推结果与 src 完全一致；同时逐条复查每个编辑点的原文内容。
  let rebuilt = '';
  let at = 0;
  for (const e of edits) {
    if (typeof e.start !== 'number' || typeof e.end !== 'number' || e.start > e.end) {
      throw new Error('fidelity: 非法区间 ' + e.kind);
    }
    if (e.start > src.length || e.end > src.length) throw new Error('fidelity: 区间越界 ' + e.kind);
    rebuilt += src.slice(at, e.start);
    rebuilt += e.text;
    at = e.end;
  }
  rebuilt += src.slice(at);
  if (rebuilt !== outDoc) throw new Error('fidelity: 重建结果与产物不一致');
  if (cursor !== src.length && outDoc.length === 0) throw new Error('fidelity: 空产物');
  // 反推校验：去掉所有插入文本后必须还原出 src
  let back = '';
  at = 0;
  for (const e of edits) {
    back += src.slice(at, e.start) + e.expect;
    at = e.end;
  }
  back += src.slice(at);
  if (back !== src) throw new Error('fidelity: 反推原文失败（有编辑点内容不符）');
}

/* ---------------------------------------------------------------- 写产物 */

const outBytes = Buffer.from(outDoc, BIN);
if (outBytes[0] === 0xef && outBytes[1] === 0xbb && outBytes[2] === 0xbf) throw new Error('output has UTF-8 BOM');
const roundTrip = outBytes.toString('utf8');
if (Buffer.byteLength(roundTrip, 'utf8') !== outBytes.length) throw new Error('output is not valid UTF-8');

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, outBytes);

/* ---------------------------------------------------------------- 断言 */

const lower = roundTrip.toLowerCase();
const mustAbsent = ['googletagmanager', 'cloudflareinsights', 'beacon.min.js', 'gtm-5gjg6jm5', 'gtag('];
const mustPresent = [
  'id="native-bridge"',
  'id="app-tweaks"',
  'human-archive-pixel-2',
  'window.AndroidBridge',
  '100bcards-save-',
  '__onPickFile',
  'perf-style',
  'id="theme-css"',
  'twDark',
  'twWide',
  'twAddCard',
  'twRename',
  'nameOverrides',
  '</body>',
  '</html>',
];
for (const m of mustAbsent) if (lower.includes(m)) throw new Error(`assert: still contains ${m}`);
for (const m of mustPresent) if (!roundTrip.includes(m)) throw new Error(`assert: missing ${m}`);

/* ---------------------------------------------------------------- 报告 */

const report = {
  node: process.version,
  src: { path: SRC, bytes: srcBytes.length },
  out: { path: OUT, bytes: outBytes.length },
  deltaBytes: outBytes.length - srcBytes.length,
  injectedBytes,
  souceBomStripped: hadBom,
  outBom: false,
  renderCore: RENDER_CORE ? { path: RENDER_CORE_PATH, bytes: Buffer.byteLength(RENDER_CORE, 'utf8') } : null,
  gamePatches: patchReport,
  edits: edits.map((e) => ({
    kind: e.kind,
    srcCharOffset: e.start,
    endExclusive: e.end,
    replacedChars: e.end - e.start,
    insertedChars: e.text.length,
    head: (e.expect || e.text).slice(0, 70),
  })),
  injected: { tag: 'script#native-bridge + script#app-tweaks', chars: NATIVE_BRIDGE.length, placedBefore: BODY_CLOSE },
};
console.log(JSON.stringify(report, null, 2));
