"use strict";
const el = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
const names = ["产品资料与实拍","生成分镜","逐镜选模型","单镜修改","预览与导出"];
const project = "折光 One · 新品发布";
const shots = [
 {title:"晨光开场",sec:5,visual:"warm",mode:"gen",line:"从清晨的第一束光开始。",source:"纯光影，无产品",prompt:"斜向光纹掠过暗色桌面，固定机位，无人物、无产品、无文字。"},
 {title:"镜框亮相",sec:7,visual:"product",line:"这就是折光 One。",source:"桌面实拍.mov　02–09 秒"},
 {title:"展开镜腿",sec:8,visual:"hinge",line:"拿起来，展开镜腿。",source:"开合动作.mov　03–11 秒"},
 {title:"光影转场",sec:5,visual:"cool",mode:"gen",line:"",source:"仅作章节过渡",prompt:"光影从画面右侧扫过空墙，缓慢消退，无人物、产品及文字。"},
 {title:"佩戴侧面",sec:7,visual:"portrait",line:"从侧面看看佩戴的样子。",source:"侧面佩戴.mov　01–08 秒"},
 {title:"品牌收尾",sec:4,visual:"product",line:"折光 One",source:"桌面实拍.mov　10–14 秒"}
];
const files = [
 ["新品说明.md","型号、外观与演示范围","文字可用于分镜"],
 ["桌面实拍.mov","镜框外观 · 两段可用","仅本地"],
 ["开合动作.mov","完整开合及同期声","仅本地"],
 ["侧面佩戴.mov","已同意本次成片使用","仅本地"],
 ["真人口播.wav","已录制与留白的 36 秒口播","仅本地"],
 ["光影参考.jpg","已授权的无产品背景","可选外发"],
 ["上市定妆照.jpg","获准用于品牌概念镜头","可选外发"]
];
const modelNames={wan:"万相 3.0",jimeng:"即梦 3.0 Pro"};
const initial = () => ({imported:false,board:0,rev:0,selected:0,brief:"制作 36 秒横版发布片。外观、开合、佩戴用原片；两个氛围镜头只出现光影。",prompt:{0:shots[0].prompt,3:shots[3].prompt},model:{0:"wan",3:"jimeng"},ref:{0:false,3:false},first:{0:false,3:false},list:{0:[],3:[]},adopt:{0:null,3:null},preview:null,history:[],boardText:shots.map(s=>s.line),caption:shots.map(s=>s.line),note:{0:"光纹太密，改成一束暖光，右侧留出片名位置。",3:"运镜再慢一些，结尾自然暗下。"}});
const key="cclink-launch-one-design-v1";
let state;
try{state=JSON.parse(localStorage.getItem(key))||initial();}catch{state=initial();}
state.first ??= {0:false,3:false};
let page=-1,second=0,timer=null,modalAction=null;
const status=(msg)=>{el("status").textContent=msg;};
function save(){try{localStorage.setItem(key,JSON.stringify(state));}catch{}}
function mutate(){state.rev++;save();}
function ready(){return state.adopt[0]!==null&&state.adopt[3]!==null;}
function stop(){if(timer!==null)clearInterval(timer);timer=null;}
function go(to){stop();page=to;render();window.scrollTo(0,0);}
function action(label,cmd,primary=false,disabled=false){return '<button '+(primary?'class="primary" ':'')+'data-act="'+cmd+'" '+(disabled?'disabled':'')+'>'+label+'</button>';}
function pic(style,label="",extra=""){return '<div class="picture pic-'+style+' '+extra+'">'+(label?'<span class="stamp">'+esc(label)+'</span>':'')+'</div>';}
const pad=n=>String(n).padStart(2,"0");
function spanTime(i){const start=shots.slice(0,i).reduce((s,r)=>s+r.sec,0);return pad(start)+"–"+pad(start+shots[i].sec)+"s";}
function candidate(i,id){return state.list[i].find(c=>c.id===id);}
function imageFor(i){return shots[i].mode==="gen"?(candidate(i,state.adopt[i])?.visual||shots[i].visual):shots[i].visual;}
function mapPage(){
 const descriptions=[
  ["导入产品说明、三段实拍、口播及可外发的参考图。","得到作品素材库"],
  ["按 36 秒目标生成六镜；逐行确认口播、来源与时长。","得到已确认分镜"],
  ["实拍镜绑定源片；光影镜选择模型、参考与预算。","生成候选，人工采用"],
  ["冷光太抢眼？只改第 1 镜指令，比较 A/B 后替换。","其余五镜沿用"],
  ["检查声画与字幕，按当前版本预览，导出本地文件。","MP4、SRT 和来源清单"]
 ];
 return '<article class="map"><div class="hero"><div class="heroCopy"><div class="over">新品发布片　/　制作流程</div><h1>折光 One · 36 秒怎样成片</h1><p>4 镜使用产品实拍，2 镜由 AI 生成。制作人逐镜决定画面。</p><small>16:9 横版　·　中文口播　·　虚构新品与示意帧</small></div><div class="heroPic pic-product"></div></div><div class="sectionhead mapHead"><h2>在 CCLink Studio 里怎么做</h2><small>视频侧栏 → 新建作品 → 新品发布片</small></div><div class="flow">'+descriptions.map((d,i)=>'<section class="stepcard"><small class="mono">0'+(i+1)+'</small><b>'+names[i]+'</b><p>'+d[0]+'</p><label>'+d[1]+'</label></section>').join("")+'</div><div class="sectionhead mapHead"><h2>这条片的六个镜头</h2><small>从左到右为成片顺序</small></div><div class="strip">'+shots.map((s,i)=>'<div class="tile">'+pic(s.visual,spanTime(i))+'<b>'+s.title+'</b><small class="'+(s.mode?"warm":"good")+'">'+(s.mode?(i===0?"生成 · 万相 3.0":"生成 · 即梦 3.0 Pro"):(i===5?"实拍＋片名":"实拍 · 本地"))+'</small></div>').join("")+'</div><div class="mapFoot"><div><b>A → B　单镜头返工</b><br>旧镜头留在时间线，直到制作人采用新候选；产品外观与动作继续使用原始实拍。</div>'+action(state.imported?"继续示例作品":"进入示例作品","start",true)+'</div></article>';
}
function title(){return '<div class="between titlebar"><div><div class="sub">'+project+'　/　16:9 · 36 秒</div><h1>'+names[page]+'</h1></div><span class="pill">剪辑 v'+state.rev+'</span></div>';}
function sidebar(){return '<aside><div class="asideTitle">视频工作台</div><div class="asidenote">当前作品</div><div style="padding:0 8px;font-weight:650">折光 One 新品片</div><div class="asidenote">制作步骤</div><nav>'+names.map((n,i)=>'<button class="navbtn '+(page===i?'active':'')+'" data-act="page:'+i+'"><span>0'+(i+1)+'</span>'+n+'</button>').join("")+'</nav><div class="sidebottom">'+action("查看整条流程","map")+'</div></aside>';}
function importPage(){return '<div class="cols"><div class="vstack"><section class="panel"><div class="pad"><h3>放入本次发布片的资料</h3><small>本原型预置七份示例资料，实际产品从工作空间选择文件。</small></div><div class="fileline heading"><span>文件</span><span>内容</span><span>使用范围</span></div>'+files.map(f=>'<div class="fileline"><b>'+f[0]+'</b><span class="sub">'+f[1]+'</span><span class="sub">'+f[2]+'</span></div>').join("")+'</section></div><section class="panel">'+pic("product","产品外观占位图","widePic")+'<div class="pad"><h3>创作要求</h3><p>产品名用「折光 One」。演示镜框、开合和佩戴；“续航一整天”没有资料依据，留在待核对区。</p><label class="entry"><span>分镜要求</span><textarea id="brief" '+(state.board?"readonly":"")+'>'+esc(state.brief)+'</textarea></label><small>分镜请求只附确认的文字及镜头标签。真人素材保留在本机。</small></div></section></div><div class="actions">'+action(state.imported?"前往分镜":"导入七份示例资料","import",true)+'</div>';}
function storyboard(){if(!state.imported)return blocked("先导入资料，分镜才有可以引用的型号和实拍。",0);return '<div class="panel"><div class="pad between"><div><h3>六镜发布片</h3><small>'+esc(state.brief)+'</small></div><b class="mono">00:36</b></div>'+(state.board?shots.map((s,i)=>'<div class="boardrow">'+pic(s.visual)+'<span><b>'+s.title+'</b><br><small>'+spanTime(i)+'</small></span><span><input type="text" data-line="'+i+'" aria-label="镜头 '+(i+1)+' 口播" value="'+esc(state.boardText[i])+'"'+(state.board===2?' readonly':'')+'><small>'+(s.mode&&candidate(i,state.adopt[i])?.first?'本镜已改为产品概念画面 · 定妆照首帧':s.source)+'</small></span><span class="tag '+(s.mode?"warm":"good")+'">'+(s.mode?(candidate(i,state.adopt[i])?.first?"AI 产品概念":"AI 氛围"):"实拍锁定")+'</span></div>').join(""):'<div class="pad">点击「生成分镜提案」。确认文字发送范围后，六行提案会出现在这里。</div>')+'</div><div class="actions">'+(state.board===0?action("生成分镜提案","boardgen",true):state.board===1?action("确认这版分镜","boardconfirm",true):action("逐镜设置并生成","page:2",true))+'</div>';}
function blocked(msg,to){return '<div class="panel pad"><p>'+msg+'</p><div class="actions">'+action("前往"+names[to],"page:"+to,true)+'</div></div>';}
function shotNav(){return '<div class="shots">'+shots.map((s,i)=>'<button class="shot '+(state.selected===i?'active':'')+'" data-act="shot:'+i+'">'+pad(i+1)+'　'+s.title+'</button>').join("")+'</div>';}
function localShot(i){const s=shots[i];return '<div class="cols"><section class="panel">'+pic(s.visual,"示意帧 · "+spanTime(i),"widePic")+'<div class="pad"><h3>'+s.title+'</h3><p>'+s.source+'</p></div></section><section class="panel pad"><div class="over">实拍镜头</div><h2>已绑定原片</h2><p>'+esc(state.boardText[i])+'</p><p class="sub">成片时长 '+s.sec+' 秒。这个镜头用产品原片保留外形与动作；原型里可转到两个光影镜查看模型与候选。</p><div class="actions">'+action("查看开场镜头","shot:0")+'</div></section></div>';}
function opts(i){return '<label class="entry"><span>本镜模型</span><select id="model"><option value="wan" '+(state.model[i]==="wan"?"selected":"")+'>万相 3.0 · 文字或参考图</option><option value="jimeng" '+(state.model[i]==="jimeng"?"selected":"")+' '+(state.ref[i]||state.first[i]?"disabled":"")+'>即梦 3.0 Pro · 仅文字</option></select></label><label class="check"><input id="ref" type="checkbox" '+(state.ref[i]?"checked":"")+' '+(state.model[i]==="jimeng"||state.first[i]?"disabled":"")+'>附上光影参考.jpg <small>· 已有外发授权</small></label><label class="check"><input id="first" type="checkbox" '+(state.first[i]?"checked":"")+' '+(state.model[i]==="jimeng"||state.ref[i]?"disabled":"")+'>用上市定妆照作首帧 <small>· 产品图生视频</small></label>'+(state.first[i]?'<p class="sub">将用授权定妆照生成品牌概念镜头。返回后逐帧核对镜框、铰链和标识，功能演示仍取实拍。</p>':"");}
function makeShot(i){const s=shots[i],list=state.list[i],used=candidate(i,state.adopt[i]);return '<div class="cols"><section class="panel">'+pic(state.first[i]?"product":used?.visual||s.visual,state.first[i]?"即将提交的首帧 · 上市定妆照.jpg":used?"当前采用 · "+used.id:"分镜意向图 · 待采用","widePic")+'<div class="pad"><h3>'+s.title+'　<span class="sub">'+spanTime(i)+'</span></h3><p>'+(state.first[i]?'产品概念镜头 · 单张授权照片作首帧':s.source)+'。'+(used?'当前采用 '+used.id+'。':'此镜尚缺可交付画面。')+'</p></div></section><section class="panel pad"><h3>生成设置</h3>'+opts(i)+'<label class="entry"><span>画面指令</span><textarea id="prompt">'+esc(state.prompt[i])+'</textarea></label><small>16:9　·　720p 目标　·　5 秒　·　每次 1 条</small><div class="actions">'+action("核对并生成 1 条","submit",true)+(list.length?action("审阅 "+list.length+" 条候选","page:3"):"")+'</div></section></div>';}
function review(i){const list=state.list[i];if(!list.length)return blocked("当前镜头还没有候选。先选择模型，生成一条再进行比较。",2);return '<div class="cols"><div class="vstack"><div class="sectionhead"><h2>'+shots[i].title+' · 候选对比</h2><small>保留每次结果，可换回旧版</small></div><div class="pair">'+list.slice().reverse().map(c=>'<section class="panel candidate '+(c.id===state.adopt[i]?'used':'')+'">'+pic(c.visual,'候选 '+c.id)+'<div class="pad"><div class="between"><b>'+c.id+' · '+modelNames[c.model]+'</b>'+(c.id===state.adopt[i]?'<span class="tag good">当前采用</span>':'')+'</div><p class="sub">'+esc((c.first?"产品定妆照首帧 · ":"")+(c.note||c.prompt))+'</p>'+action(c.id===state.adopt[i]?"已在时间线":"采用 "+c.id,"adopt:"+c.id,false,c.id===state.adopt[i])+'</div></section>').join("")+'</div></div><section class="panel pad"><div class="over">只重做第 '+(i+1)+' 镜</div><h3>哪里不满意？</h3><label class="entry"><span>给下一条候选的修改意见</span><textarea id="note">'+esc(state.note[i])+'</textarea></label>'+opts(i)+'<small>本次重生沿用原画面指令，并附上本次修改意见。当前采用版一直保留到你替换。</small><div class="actions">'+action("只重做这一镜","redo",true)+'</div></section></div><div class="actions">'+action("查看另一生成镜","other")+(ready()?action("去整片预览","page:4",true):"")+'</div>';}
function exportPage(){if(state.board!==2)return blocked("先确认分镜并确定每个镜头的来源。",1);const missing=[0,3].filter(i=>!state.adopt[i]);if(missing.length)return '<div class="panel pad"><h2>整片还缺 '+missing.length+' 个镜头</h2><p>四个实拍镜已绑定原片，下面的生成镜还没有采用的版本。</p><div class="actions">'+missing.map(i=>action("去补「"+shots[i].title+"」","missing:"+i)).join("")+'</div></div>';return '<div class="cols"><section class="panel"><div id="previewPic"></div><div class="pad"><div class="between"><h3>整片预览</h3><span id="at" class="mono"></span></div><input id="scrub" aria-label="成片预览位置" class="slider" type="range" min="0" max="36" value="'+second+'"><div class="actions">'+action(timer?"暂停分镜预演":"播放分镜预演","play")+'<small>交互图用静帧预演；产品版播放合成音视频。</small></div></div></section><section class="panel pad"><h3>导出这次剪辑</h3><p class="sub">1920×1080 · 30 fps · H.264 / AAC<br>720p 生成镜按工程尺寸适配。</p>'+shots.map((s,i)=>'<div class="between sceneLine"><span>'+pad(i+1)+'　'+s.title+'</span><small>'+(s.mode?modelNames[candidate(i,state.adopt[i]).model]+' / '+state.adopt[i]:'已绑定实拍')+'</small></div>').join("")+'<div class="actions">'+action(state.preview===state.rev?"当前版已核对":"确认已核对当前版","approve",false,state.preview===state.rev)+action("模拟导出当前版","export",true,state.preview!==state.rev)+'</div>'+state.history.map(r=>'<div class="hist">v'+r.rev+' · '+esc(r.name)+'<br><small>H.264 MP4　/　SRT　/　来源 JSON · 示意记录</small></div>').join("")+'</section></div>';}
function previewPic(){if(!el("previewPic"))return;let sum=0;const i=shots.findIndex((s,i)=>{sum+=s.sec;return second<sum||i===5;});el("previewPic").innerHTML='<div class="picture previewFrame pic-'+imageFor(i)+'">'+(shots[i].mode?'<span class="synthetic">AI 生成画面</span>':"")+(i===0||i===5?'<span class="frameTitle">折光 One</span>':"")+'<div class="caption"><span>'+esc(state.boardText[i])+'</span></div><span class="stamp">'+pad(i+1)+' · '+shots[i].title+'</span></div>';el("at").textContent="00:"+pad(second)+" / 00:36";el("scrub").value=second;}
function render(){const i=state.selected;let html;if(page===-1)html=mapPage();else{let body;if(page===0)body=importPage();else if(page===1)body=storyboard();else if(page===4)body=exportPage();else if(state.board!==2)body=blocked("需要先审阅并确认分镜。",1);else body=shotNav()+(shots[i].mode?(page===2?makeShot(i):review(i)):localShot(i));html='<div class="shell">'+sidebar()+'<main class="main">'+title()+body+'<p class="footerhint">设计原型 · 示意帧均为虚构产品素材；生成、试听和文件交付以实施版为准。</p></main></div>';}el("app").innerHTML=html;previewPic();status("本地设计原型　·　未连接模型或发布平台");}
function ask(title,body,yes,fn){el("modalTitle").textContent=title;el("modalBody").innerHTML=body;el("yes").textContent=yes;modalAction=fn;el("confirm").showModal();}
el("confirm").addEventListener("close",()=>{const fn=modalAction;modalAction=null;if(el("confirm").returnValue==="ok")fn?.();el("confirm").returnValue="";});
function generate(i,redo){const model=state.model[i],prompt=state.prompt[i].trim(),note=redo?state.note[i].trim():"";
 if(!prompt||(redo&&!note)){status("请填入本镜的画面指令或这次重做的修改意见。");return;}
 const visual=state.first[i]?"上市定妆照.jpg（首帧，已获外发授权）":state.ref[i]?"光影参考.jpg（已获外发授权）":"无附件";
 ask("只提交「"+shots[i].title+"」",'<p>'+modelNames[model]+'　·　5 秒　·　1 个候选</p><p>'+esc(prompt)+'</p>'+(note?'<p>修改意见　'+esc(note)+'</p>':'')+'<p>外发内容　文字指令；'+visual+'</p><p>成本　'+(model==="wan"?'北京标准版预计 ¥3.00（720p、5 秒、无视频输入）':'当前接口不返回预估价，按服务账号计费')+'</p><p class="sub">原型仅显示预置候选，不提交请求或产生费用。</p>',"确认本次生成",()=>{const list=state.list[i],id="v"+(list.length+1);list.push({id,model,prompt,note,ref:state.ref[i],first:state.first[i],visual:state.first[i]?"product":i===0?(list.length===0?"cool":"warm"):(list.length===0?"cool":"warm")});save();go(3);status("候选 "+id+" 已就绪，采用后才会进入整片。");});}
el("app").addEventListener("input",e=>{const t=e.target;if(t.id==="scrub"){second=Number(t.value);previewPic();return;}if(t.id==="brief")state.brief=t.value;else if(t.id==="prompt"||t.id==="note")state[t.id][state.selected]=t.value;else if(t.dataset.line!==undefined)state.boardText[Number(t.dataset.line)]=t.value;else return;save();});
el("app").addEventListener("change",e=>{const t=e.target;if(t.id==="model")state.model[state.selected]=t.value;else if(t.id==="ref")state.ref[state.selected]=t.checked;else if(t.id==="first"){state.first[state.selected]=t.checked;const productPrompt="以新品定妆照为首帧，固定镜框，缓慢推近，改变背景光线，无文字；保留原有镜腿和标识。";if([productPrompt,shots[state.selected].prompt].includes(state.prompt[state.selected]))state.prompt[state.selected]=t.checked?productPrompt:shots[state.selected].prompt;}else return;save();render();});
el("app").addEventListener("click",e=>{const b=e.target.closest("[data-act]");if(!b)return;const [cmd,arg]=b.dataset.act.split(":");const i=state.selected;
 switch(cmd){
 case "map":go(-1);break;
 case "start":go(state.imported?(state.board===2?2:1):0);break;
 case "page":go(Number(arg));break;
 case "shot":state.selected=Number(arg);save();go(page);break;
 case "missing":state.selected=Number(arg);save();go(state.list[Number(arg)].length?3:2);break;
 case "other":state.selected=i===0?3:0;save();go(state.list[state.selected].length?3:2);break;
 case "import":if(!state.imported){state.imported=true;mutate();}go(1);break;
 case "boardgen":ask("生成文字分镜提案","<p>发送已确认的产品说明、创作要求和本地镜头标签。实拍原文件、真人录音及参考图留在本机。</p><p class='sub'>实际 Agent 可能产生文字模型用量。此处展示固定的六镜提案。</p>","生成分镜",()=>{state.board=1;save();render();});break;
 case "boardconfirm":state.board=2;mutate();go(2);break;
 case "submit":generate(i,false);break;
 case "redo":generate(i,true);break;
 case "adopt":{
   const next=candidate(i,arg);if(!next||state.adopt[i]===arg)break;
   const commit=()=>{state.adopt[i]=arg;mutate();render();status("仅更新「"+shots[i].title+"」。当前采用 "+arg+"，请核对新版整片。");};
   const oldProduct=Boolean(candidate(i,state.adopt[i])?.first);
   if(Boolean(next.first)!==oldProduct){const use=next.first?"产品概念画面":"纯光影";ask("一并更新第 "+(i+1)+" 镜的分镜用途？","<p>新候选的画面用途为「"+use+"」。采用时，这一镜的分镜及来源记录一起更新，初版简报与其他镜头保留。</p>","更新本镜并采用",commit);}else commit();
   break;
 }
 case "play":if(timer){stop();render();}else{if(second>=36)second=0;timer=setInterval(()=>{second++;if(second>=36){second=36;stop();render();}else previewPic();},1000);render();}break;
 case "approve":state.preview=state.rev;save();render();break;
 case "export":ask("导出剪辑 v"+state.rev,"<p>另存本版 MP4、中文字幕 SRT 和逐镜来源清单。历史版本独立保存。</p><p class='sub'>此处只演示新增导出记录。</p>","记录本次模拟导出",()=>{state.history.unshift({rev:state.rev,name:"折光One_v"+state.rev+"_"+(state.history.length+1)+".mp4"});save();render();});break;
 }
});
render();
