  // ==================== AI History & Execution ====================
  function xrhHistoryNameKey(account = state.accountKey) {
    return 'xrh_ai_history_titles_v1_' + (account || 'default');
  }
  function xrhHistoryNames(account) {
    try { const value = JSON.parse(localStorage.getItem(xrhHistoryNameKey(account)) || '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; }
  }
  const XRH_SHARE_MARK = '\n\n<!--XRH_SHARE_V1-->\n';
  const xrhShareImageOk = v => typeof v === 'string' && /^data:image\/(?:png|jpeg|jpg|webp|bmp);base64,[A-Za-z0-9+/=]+$/i.test(v);
  const XRH_TITLE_MARK = '\n\n<!--XRH_TITLE_V1-->\n';
  function xrhDecodeSharedHistory(h) {
    let text = String(h.content || ''), i = text.lastIndexOf(XRH_TITLE_MARK);
    if (i >= 0) {
      try { const title = JSON.parse(text.slice(i + XRH_TITLE_MARK.length)); if (typeof title === 'string' && title.trim() && title.length <= 512) {text=text.slice(0,i);h={...h,title,content:text,xrhCustomTitle:true};} } catch {}
    }
    i = text.lastIndexOf(XRH_SHARE_MARK);
    if (i < 0) return h;
    try { const assets = JSON.parse(text.slice(i + XRH_SHARE_MARK.length)); if (assets?.format === 'xrh-note-assets-v1') return {...h, content:text.slice(0,i), shareData:assets}; } catch {}
    return h;
  }
  const xrhStoredNoteContent = (content, assets, title) => content + (assets ? XRH_SHARE_MARK + JSON.stringify(assets) : '') + (title ? XRH_TITLE_MARK + JSON.stringify(title) : '');
  function xrhShareLookup(note, course) {
    return note.shareData ? new Map(note.shareData.lookup || []) : buildLiveLookupForCourse(course, note.courseName);
  }
  function xrhValidateSharePackage(raw) {
    if (raw?.format !== 'xrh-note-share' || raw.version !== 1) throw Error('请选择课程中心导出的总结分享包');
    const n = raw.note, a = raw.assets;
    if (!n || !['extract','summary'].includes(n.kind) || typeof n.content !== 'string' || !n.content.trim() || n.content.length > 2e6 || (n.content.includes(XRH_SHARE_MARK) || n.content.includes(XRH_TITLE_MARK)) || typeof n.courseName !== 'string' || !n.courseName.trim() || n.courseName.length > 200 || typeof n.title !== 'string' || n.title.length > 512) throw Error('分享笔记格式无效');
    const validId = id => /^\d{1,30}$/.test(String(id));
    const ids = [...new Set((Array.isArray(n.liveIds) ? n.liveIds : []).filter(validId).map(String))];
    const lookup = (Array.isArray(a?.lookup) ? a.lookup : []).filter(x => Array.isArray(x) && /^(?:\d{1,3}(?:_\d{1,3})?|default)$/.test(x[0]) && validId(x[1])).map(x => [String(x[0]),String(x[1])]);
    const allowed = new Set(lookup.map(x => x[1])); let size = 0;
    const slides = (Array.isArray(a?.slides) ? a.slides : []).map((v,i) => {
      if (!v || !allowed.has(String(v.liveId)) || !xrhShareImageOk(v.thumb) || !Number.isFinite(v.startSec) || !Number.isFinite(v.endSec) || v.startSec < 0 || v.endSec < v.startSec) throw Error('分享包包含无效 PPT 图片或时间信息');
      size += v.thumb.length; if (size > 40e6 || i > 500) throw Error('分享包图片过多，请分次分享');
      return {liveId:String(v.liveId),id:String(i),startSec:v.startSec,endSec:v.endSec,timeLabel:String(v.timeLabel || '').slice(0,64),thumb:v.thumb,sharedImage:true};
    });
    return {note:{kind:n.kind,courseName:n.courseName,title:n.title,content:n.content,liveIds:ids},assets:{format:'xrh-note-assets-v1',lookup,slides,pptEnabled:a?.pptEnabled===true||slides.length>0}};
  }
  // PPT participation belongs to the specific generation request / note.
  function xrhCustomWantsPpt(value) {
    const ppt = '(?:ppt|课件|幻灯片)', action = '(?:结合|参考|对照|配合|附上|附带|保留|插入|展示|匹配|带上|加入|使用|配图|提取|添加|包含|讲解|引用)';
    return String(value || '').toLowerCase().split(/[，。；;！？!?\n,]/).some(s => {
      if (!new RegExp(ppt).test(s)) return false;
      if (new RegExp('(?:不(?:要|用|需(?:要)?|必|再|结合|带)|无需|禁止|取消|去掉|去除|排除|别|仅(?:用|根据)字幕|只(?:用|根据)字幕)[^，。；;！？!?]{0,12}?' + ppt + '|' + ppt + '[^，。；;！？!?]{0,8}?(?:不需要|不要|不用|不带|关闭|取消|去掉|去除|删除|不要附)').test(s)) return false;
      return new RegExp(action + '.{0,18}?' + ppt + '|' + ppt + '.{0,12}?(?:讲题|配图|对照|参考|图文结合|原图|截图|图片)|图文对照.{0,9}?' + ppt).test(s);
    });
  }
  function xrhWantsPpt(mod) {return Boolean(mod?.tags?.ppt || xrhCustomWantsPpt(mod?.customPrompt));}
  function xrhPptPolicyKey(account=state.accountKey){return 'xrh_note_ppt_v1_'+(account||'default');}
  function xrhPptPolicyMap(account=state.accountKey){try{return JSON.parse(localStorage.getItem(xrhPptPolicyKey(account))||'{}')||{};}catch{return {};}}
  function xrhNotePptEnabled(note) {
    if(!note)return false;
    const v=xrhPptPolicyMap()[String(note.id)];
    return typeof v==='boolean'?v:Boolean(note.shareData?.pptEnabled||note.shareData?.slides?.length);
  }
  // Old generation jobs did not save the PPT toggle. Recover it from time-matched
  // AI PPT exports, not from a course merely having reusable slides.
  function xrhRestoreLegacyPptPolicies(notes, account=state.accountKey) {
    if(!notes?.length)return;
    const key='xrh_note_ppt_restore_v1_'+(account||'default');
    if(localStorage.getItem(key))return;
    const groups=new Map(), entries=[];
    const add=(r,t)=>{if(r.courseName&&r.liveId&&Number(t)>0)entries.push([r.courseName,String(r.liveId),Number(t)]);};
    for(const r of xrhAutoPptHistory())add(r,r.createdAt);
    for(const r of xrhSharedPptRows(account)){
      if(r.source==='ai')add(r,r.createdAt);
      const ts=String(r.pdfPath||'').match(/-AI-PPT-(\d+)\.pdf$/i);if(ts)add(r,ts[1]);
    }
    entries.sort((a,b)=>a[2]-b[2]);
    for(const [c,id,t] of entries){
      const gs=groups.get(c)||[];let g=gs[gs.length-1];
      if(!g||t-g.end>480000){g={start:t,end:t,ids:new Set(),hits:[]};gs.push(g);groups.set(c,gs);}
      g.end=t;g.ids.add(id);
    }
    const eligible=notes.filter(n=>n.kind==='extract'&&!n.shareData);
    const inferred=new Set(), explicit=/^(?:#{1,6}\s+[^\n]*(?:结合\s*PPT|PPT\s*(?:对照|讲题|例题详解|例题整理|识图补充))|[^\n]{0,40}(?:按\s*PPT\s*(?:出现顺序|中的例题)|对照自动提取的\s*PPT\s*截图))/im;
    for(const n of eligible){
      const t=Number(n.createdAt),ids=(n.liveIds||[]).map(String);
      for(const g of groups.get(n.courseName)||[]){
        if(t>=g.start&&t<=g.end+2100000&&ids.some(id=>g.ids.has(id))){inferred.add(n.id);g.hits.push(t);}
      }
      if(explicit.test(n.content||''))inferred.add(n.id);
    }
    // A failed export for one lesson in a multi-lesson generation still belongs
    // to the same PPT request, if it lies among independently matched notes.
    for(const n of eligible){
      const t=Number(n.createdAt);
      for(const g of groups.get(n.courseName)||[]){
        if(g.hits.length>=4&&t>=Math.min(...g.hits)&&t<=Math.max(...g.hits))inferred.add(n.id);
      }
    }
    xrhSetPptPolicy([...inferred],true,account,true);
    localStorage.setItem(key,'1');
  }
  function xrhSetPptPolicy(ids, enabled, account=state.accountKey, keepExisting=false){
    if(!ids?.length)return;
    const m=xrhPptPolicyMap(account);
    for(const id of ids)if(id&&(!keepExisting||typeof m[String(id)]!=='boolean'))m[String(id)]=Boolean(enabled);
    localStorage.setItem(xrhPptPolicyKey(account),JSON.stringify(m));
  }
  function xrhResultPptEnabled(mod){
    const h=mod?.activeHistoryId&&(mod.history||[]).find(h=>String(h.id)===String(mod.activeHistoryId));
    if(h)return xrhNotePptEnabled(h);
    const matches=(mod?.history||[]).filter(h=>h.content===mod.resultMd);
    if(matches.length===1&&!mod.running)return xrhNotePptEnabled(matches[0]);
    return mod?.resultPpt===true;
  }
  function xrhPptRunKey(account=state.accountKey){return 'xrh_note_ppt_batch_v1_'+(account||'default');}
  function xrhSyncPptBatch(mod, st){
    let run;try{run=JSON.parse(localStorage.getItem(xrhPptRunKey())||'null');}catch{}
    const times=(st.queue||[]).map(q=>Number(q.startedAtMs)||0).filter(Boolean);
    const first=times.length?Math.min(...times):Number(st.finishedAtMs)||0;
    const same=run&&run.course===st.courseName&&first>=run.at;
    if(same){
      mod.resultPpt=run.enabled===true;
      // The native worker reports exact IDs for both merged and per-lesson records.
      if(st.savedIds?.length)xrhSetPptPolicy(st.savedIds,mod.resultPpt,state.accountKey,true);
    }else if(first)mod.resultPpt=false;
  }
  async function xrhMakeShare(note) {
  const allowPpt=xrhNotePptEnabled(note);
  let assets = note.shareData;
  if (assets && !allowPpt) assets={...assets,slides:[],pptEnabled:false};
  if (!assets || (allowPpt && !assets.slides?.length)) {
    const course = state.courses.find(c => c.courseName === note.courseName), lookup = xrhShareLookup(note,course);
    const view = document.createElement('div'); view.innerHTML = renderMarkdown(note.content,lookup);
    const refs = [...view.querySelectorAll('.xrh-ts-jump')].map(b => ({liveId:String(b.dataset.jumpLive),sec:Number(b.dataset.jumpSec)}));
    const liveIds = new Set(refs.map(r => r.liveId));
    const slides = [], seen = new Set(); let missing = 0, size = 0;
    if(allowPpt) for (const id of liveIds) if (!xrhAiPptCache[id]?.length) await xrhLazyLoadPptManifest(note.courseName,id);
    for (const ref of allowPpt ? refs : []) {
      const hit = xrhValidPptSlides(ref.liveId).find(s => ref.sec >= s.startSec && ref.sec <= s.endSec);
      if (!hit) {missing++;continue;}
      const key = ref.liveId + ':' + hit.id; if (seen.has(key)) continue; seen.add(key);
      const thumb = await xrhPptFullImage(hit) || hit.thumb; if (!xrhShareImageOk(thumb)) {missing++;continue;}
      size += thumb.length;if (size > 40e6) throw Error('分享包超过约 40 MB，请拆分笔记后分享');
      slides.push({liveId:ref.liveId,id:hit.id,startSec:hit.startSec,endSec:hit.endSec,timeLabel:hit.timeLabel,thumb,sharedImage:true});
    }
    assets = {format:'xrh-note-assets-v1',lookup:[...lookup].filter(x => liveIds.has(String(x[1]))),slides,pptEnabled:allowPpt};
    if (missing) showToast('部分出处没有可用 PPT，分享包仍保留文字及回放出处','info');
  }
  if(assets)assets={...assets,pptEnabled:allowPpt};
  const payload = {format:'xrh-note-share',version:1,note:{kind:note.kind,courseName:note.courseName,title:note.title,content:note.content,liveIds:note.liveIds || []},assets};
  xrhValidateSharePackage(payload);
  return payload;
  }
  let xrhShareExportBusy=false;
  async function xrhExportSharedNotes(notes) {
    if(!notes.length || xrhShareExportBusy)return;
    xrhShareExportBusy=true;const account=state.accountKey;
    document.getElementById('xrh-share-export-loading')?.remove();
    const loadingDlg=document.createElement('div');
    loadingDlg.id='xrh-share-export-loading';
    loadingDlg.className='xrh-alert-backdrop';
    loadingDlg.innerHTML=`<div class="xrh-alert-dialog" role="status" aria-live="polite" style="width:min(420px,90vw);text-align:center;padding:24px 26px;">
      <div class="xrh-spinner" style="width:28px;height:28px;margin:0 auto 12px;"></div>
      <h3 class="xrh-alert-title" style="margin:0 0 6px;">正在生成 AI 总结分享包…</h3>
      <p id="xrh-share-loading-desc" class="xrh-alert-desc" style="margin:0;">正在打包第 1 / ${notes.length} 篇笔记及关联 PPT 图片，内容较多时可能需要加载一会儿，请稍候…</p>
    </div>`;
    document.body.appendChild(loadingDlg);
    const setLoadingDesc=(msg)=>{const el=loadingDlg.querySelector('#xrh-share-loading-desc');if(el)el.textContent=msg;};
    try {
      const packages=[];let bytes=0,ppt=0;
      for(let i=0;i<notes.length;i++) {
        const note=notes[i];
        setLoadingDesc(`正在打包第 ${i+1} / ${notes.length} 篇笔记及关联 PPT 图片，内容较多时可能需要加载一会儿，请稍候…`);
        const pack=await xrhMakeShare(note);
        if(account!==state.accountKey)throw Error('账号已切换，请重新选择笔记');
        bytes+=new TextEncoder().encode(JSON.stringify(pack)).length;
        if(bytes>100e6)throw Error('分享包超过 100 MB，请减少选择的笔记数量后分批分享');
        ppt+=pack.assets.slides.length;packages.push(pack);
      }
      setLoadingDesc('打包完成，正在打开保存位置对话框…');
      const batch=packages.length>1;
      const payload=batch?{format:'xrh-note-batch-share',version:1,packages}:packages[0];
      const name=batch?'批量总结分享-'+notes.length+'篇':sanitizeFilename(notes[0].title||notes[0].courseName)+'-总结分享';
      loadingDlg.remove();
      const res=await xrhSaveTextUnique({filename:name+'.xrhshare.json',content:JSON.stringify(payload),customPick:true,requireJson:true});
      if(res?.ok)showToast('已保存 '+notes.length+' 篇笔记、'+ppt+' 张 PPT 的分享包','success');
      else if(res?.error!=='cancelled')showToast(res?.error||'保存失败','error');
    }catch(e){showToast('分享失败：'+e,'error');}finally{loadingDlg.remove();xrhShareExportBusy=false;}
  }
  const xrhExportSharedNote=note=>note?.content&&xrhExportSharedNotes([note]);
  function xrhPickSharedNotes(){
    if(xrhShareExportBusy)return;
    const c=state.courses.find(x=>x.key===state.histSelectedCourseKey);
    const notes=[...state.aiExtract.history.map(h=>({...h,kind:'extract'})),...state.aiSummary.history.map(h=>({...h,kind:'summary'}))].filter(h=>!c||h.courseName===c.courseName);
    if(!notes.length){showToast('暂无可分享的笔记','info');return;}
    const d=document.createElement('div');d.className='xrh-alert-backdrop';
    d.innerHTML=`<div class="xrh-alert-dialog" style="width:min(700px,92vw);max-width:none"><h3 class="xrh-alert-title">批量分享笔记</h3><div style="display:flex;justify-content:space-between;align-items:center"><label><input type="checkbox" data-all> 全选（${notes.length}）</label><span data-count>已选 0 篇</span></div><div style="max-height:52vh;overflow:auto;margin:10px 0">${notes.map((h,i)=>`<label style="display:flex;gap:10px;padding:9px 0;align-items:center;border-bottom:1px solid #8884"><input type="checkbox" data-note="${i}"><span>${escapeHtml(h.courseName)} · ${escapeHtml(h.title)}<small style="display:block;opacity:.7">${h.kind==='extract'?'要点提取':'归纳总结'}</small></span></label>`).join('')}</div><div class="xrh-alert-actions"><button class="xrh-btn xrh-btn-secondary xrh-btn-sm" data-cancel>取消</button><button class="xrh-btn xrh-btn-primary xrh-btn-sm" data-export disabled>分享已选</button></div></div>`;
    const checks=[...d.querySelectorAll('[data-note]')],all=d.querySelector('[data-all]'),go=d.querySelector('[data-export]');
    const update=()=>{const n=checks.filter(x=>x.checked).length;d.querySelector('[data-count]').textContent='已选 '+n+' 篇';all.checked=n===checks.length;all.indeterminate=n>0&&n<checks.length;go.disabled=!n;};
    all.onchange=()=>{checks.forEach(x=>x.checked=all.checked);update();};checks.forEach(x=>x.onchange=update);
    d.querySelector('[data-cancel]').onclick=()=>d.remove();go.onclick=()=>{const picked=checks.filter(x=>x.checked).map(x=>notes[Number(x.dataset.note)]);d.remove();xrhExportSharedNotes(picked);};
    document.body.appendChild(d);
  }
  let xrhShareImportBusy=false;
  function xrhCanImportShare() {
    if (xrhShareImportBusy) return false;
    if (state.aiExtract.running || state.aiSummary.running) {showToast('请在当前生成完成后导入','info');return false;}
    return true;
  }
  async function xrhImportSharedNote() {
    if (!xrhCanImportShare()) return;
    const account=state.accountKey;
    try {
      const raw=await getInvoke()('pick_and_read_external_ai_result');
      if (raw) await xrhImportShareFiles([{name:'分享包',read:async()=>raw}],account);
    } catch(e) {showToast('导入失败：'+e,'error');}
  }
  function xrhPickShareFiles() {
    if (!xrhCanImportShare()) return;
    const account=state.accountKey, input=document.createElement('input');
    input.type='file';input.accept='.json,application/json';input.multiple=true;input.style.display='none';
    input.addEventListener('cancel',()=>input.remove(),{once:true});
    input.addEventListener('change',()=>{
      const files=[...input.files].map(f=>({name:f.name,read:async()=>{
        if (f.size>101e6) throw Error('分享包超过 100 MB');
        return JSON.parse((await f.text()).replace(/^\uFEFF/,''));
      }}));input.remove();if(files.length)xrhImportShareFiles(files,account);
    },{once:true});
    document.body.appendChild(input);input.click();
  }
  async function xrhImportShareFiles(files,account=state.accountKey) {
    if (!files.length || !xrhCanImportShare()) return;
    xrhShareImportBusy=true;
    let count=0,repeat=0,ppt=0,last=null,fail=[],multiple=files.length>1;
    const invoke=getInvoke(),total=files.length;
    const stopped=()=>account!==state.accountKey || state.aiExtract.running || state.aiSummary.running;
    try {
      if(stopped())throw Error('账号或生成状态已变化，请重试');
      await loadAiHistories();
      showToast('正在导入 '+total+' 个分享包…','info');
      for (let i=0;i<total;i++) {
        if(stopped()){fail.push('剩余 '+(total-i)+' 个文件未处理：账号或生成状态已变化');break;}
        document.querySelectorAll('[data-hm-share-batch],[data-hm-share-import]').forEach(btn=>{btn.disabled=true;btn.textContent='导入中 '+(i+1)+'/'+total;});
        const f=files[i];
        let list;
        try{
          const raw=await f.read();
          if(raw?.format==='xrh-note-batch-share'){
            if(raw.version!==1||!Array.isArray(raw.packages)||!raw.packages.length||raw.packages.length>200)throw Error('批量分享包格式无效');
            list=raw.packages;multiple=true;
          }else list=[raw];
        }catch(e){fail.push(f.name+'：'+String(e.message||e));continue;}
        for(let j=0;j<list.length;j++){
          if(stopped()){fail.push(f.name+'：其余笔记未处理');break;}
          try {
            const {note,assets}=xrhValidateSharePackage(list[j]);
            const mod=note.kind==='extract'?state.aiExtract:state.aiSummary;
            const existing=(mod.history || []).find(h=>h.shareData && h.content===note.content && h.courseName===note.courseName && JSON.stringify([...h.liveIds].sort())===JSON.stringify([...note.liveIds].sort()));
            if(existing){repeat++;last={kind:note.kind,item:existing};continue;}
            if(state.aiExtract.history.length+state.aiSummary.history.length>=200)throw Error('笔记已达 200 条上限，为保护原有笔记未导入');
            const saved=await invoke('save_ai_history',{...note,content:xrhStoredNoteContent(note.content,assets),accountKey:account});
            count++;ppt+=assets.slides.length;
            if(account!==state.accountKey)break;
            const added=xrhDecodeSharedHistory(saved);mod.history=[added,...(mod.history || [])];last={kind:note.kind,item:added};
          }catch(e){fail.push(f.name+' #'+(j+1)+'：'+String(e.message||e));}
        }
      }
      if(account!==state.accountKey)return;
      if(count)await loadAiHistories();
      if(!multiple && last) {
        const item=(last.kind==='extract'?state.aiExtract:state.aiSummary).history.find(h=>h.id===last.item.id)||last.item;
        state.histSelectedCourseKey=state.courses.find(c=>c.courseName===item.courseName)?.key || null;
        xrhOpenHistoryNote(last.kind,item);
      } else {state.histSelectedCourseKey=null;state.activeTab='ai_history';render();}
      const msg='导入完成：新增 '+count+' 条（'+ppt+' 张 PPT），跳过重复 '+repeat+' 条'+(fail.length?'，未完成 '+fail.length+' 项':'')+'，笔记状态已同步';
      showToast(msg,fail.length?'info':'success');
      if(fail.length) {
        const report=document.createElement('div');report.className='xrh-alert-backdrop';
        report.innerHTML='<div class="xrh-alert-dialog"><h3 class="xrh-alert-title">导入报告</h3><p class="xrh-alert-desc"></p><pre style="white-space:pre-wrap;max-height:280px;overflow:auto;font:inherit"></pre><button class="xrh-btn xrh-btn-primary xrh-btn-sm">关闭</button></div>';
        report.querySelector('p').textContent=msg;report.querySelector('pre').textContent=fail.join('\n');report.querySelector('button').onclick=()=>report.remove();document.body.appendChild(report);
      }
    } catch(e){showToast('导入失败：'+e,'error');}
    finally {
      xrhShareImportBusy=false;
      document.querySelectorAll('[data-hm-share-batch],[data-hm-share-import]').forEach(btn=>{btn.disabled=false;btn.textContent=btn.hasAttribute('data-hm-share-batch')?'批量导入':'导入分享总结';});
    }
  }
  function xrhApplyHistoryNames(items, kind, names) {
    return (items || []).map((raw) => {
      const h = xrhDecodeSharedHistory(raw);
      const title = names[`${kind}:${h.id}`];
      return !h.xrhCustomTitle && typeof title === 'string' && title ? { ...h, title, xrhCustomTitle:true } : h;
    });
  }
  async function xrhSetHistoryName(kind, id, title, account = state.accountKey) {
    const value = String(title || '').trim().replace(/\.(md|markdown|txt|pdf)$/i, '').trim();
    if (!id || !value || value.length > 512 || account !== state.accountKey) return false;
    if (state.aiExtract.running || state.aiSummary.running) {showToast('请在当前生成完成后修改笔记名称','info');return false;}
    const invoke = getInvoke();
    if (!invoke) {showToast('历史记录服务未就绪，名称未保存','error');return false;}
    try {
      // Fetch the current stored record, not a possibly stale viewer copy.
      const rows = await invoke('load_ai_history',{kind,accountKey:account});
      const raw = (rows || []).find(x => String(x.id) === String(id));
      if (!raw || account !== state.accountKey || state.aiExtract.running || state.aiSummary.running) throw Error('记录或生成状态已变化，请重试');
      const note = xrhDecodeSharedHistory(raw);
      // The original portable backend lacks rename_ai_history; store a validated title tail in the existing history JSON.
      const updated = await invoke('update_ai_history_content',{id:String(id),content:xrhStoredNoteContent(note.content,note.shareData,value),accountKey:account});
      if (xrhDecodeSharedHistory(updated || {}).title !== value) throw Error('名称保存结果未通过验证');
      // Native builds can also keep the canonical title field in sync.
      try { await invoke('rename_ai_history',{id:String(id),title:value,accountKey:account}); } catch {}
      try { const names=xrhHistoryNames(account);names[`${kind}:${id}`]=value;localStorage.setItem(xrhHistoryNameKey(account),JSON.stringify(names)); } catch {}
      if (account === state.accountKey) {
        const mod = kind === 'summary' ? state.aiSummary : state.aiExtract;
        const h = (mod.history || []).find(x => String(x.id) === String(id));
        if(h){h.title=value;h.xrhCustomTitle=true;}
        if(String(state.histViewer?.id) === String(id) && state.histViewer?.kind === kind){state.histViewer.title=value;state.histViewer.xrhCustomTitle=true;}
      }
      return true;
    } catch(e) {showToast('名称未保存：'+String(e.message||e),'error');return false;}
  }
  function xrhHistoryExportFilename(item, fallback) {
    return item?.xrhCustomTitle ? `${sanitizeFilename(item.title)}.md` : fallback;
  }
  async function xrhApplySavedHistoryName(kind, id, result, account) {
    const filename = result?.filename || (result?.pdfPath || '').split(/[\\/]/).pop();
    return !!(result?.ok && filename && id) && await xrhSetHistoryName(kind, id, filename, account);
  }
  async function loadAiHistories() {
    const invoke = getInvoke();
    if (!invoke) return;
    try {
      const account = state.accountKey;
      const extracted = await invoke('load_ai_history', { kind: 'extract', accountKey: account });
      const summarized = await invoke('load_ai_history', { kind: 'summary', accountKey: account });
      if (state.accountKey !== account) return;
      const names = xrhHistoryNames(account);
      state.aiExtract.history = xrhApplyHistoryNames(extracted, 'extract', names);
      state.aiSummary.history = xrhApplyHistoryNames(summarized, 'summary', names);
      xrhRestoreLegacyPptPolicies(state.aiExtract.history, account);
      const hv = state.histViewer;
      if (hv) {const latest=(hv.kind==='summary'?state.aiSummary:state.aiExtract).history.find(h=>String(h.id)===String(hv.id));if(latest){hv.title=latest.title;hv.xrhCustomTitle=latest.xrhCustomTitle;}}
    } catch {}
  }

  function getSessionPlayablePeriods(s) {
    if (Array.isArray(s?.periods) && s.periods.length > 0) {
      const valid = s.periods
        .filter((p) => (p.status === 2 || p.status === 1) && p.id)
        .sort((a, b) => {
          const jDiff = (Number(a.jie) || 0) - (Number(b.jie) || 0);
          if (jDiff !== 0) return jDiff;
          // Prefer s.primaryId when multiple duplicate liveIds exist for the same jie
          if (String(a.id) === String(s.primaryId)) return -1;
          if (String(b.id) === String(s.primaryId)) return 1;
          // Prefer completed replay (status 2) over live (status 1)
          return (b.status === 2 ? 1 : 0) - (a.status === 2 ? 1 : 0);
        });
      // Deduplicate by jie (so merged multi-class duplicates like 2x 第3节 + 2x 第4节 collapse to 2 unique periods)
      const deduped = [];
      const seenJie = new Set();
      const seenId = new Set();
      for (const p of valid) {
        const pid = String(p.id);
        const jKey = p.jie ? String(p.jie) : '';
        if (seenId.has(pid)) continue;
        if (jKey && seenJie.has(jKey)) continue;
        seenId.add(pid);
        if (jKey) seenJie.add(jKey);
        deduped.push(p);
      }
      if (deduped.length > 0) return deduped;
    }
    if (s?.primaryId) {
      return [{ id: s.primaryId, jie: s.primaryJie || 1, status: s.status || 2, timeStr: '' }];
    }
    return [];
  }

  // Cross-semester course index loaded lazily from local courses_cache_*.json
  const crossSemesterIndex = { loaded: false, byLiveId: new Map(), byCourseName: new Map() };

  async function ensureCrossSemesterIndex() {
    if (crossSemesterIndex.loaded) return crossSemesterIndex;
    const invoke = getInvoke();
    if (!invoke) return crossSemesterIndex;
    const sems = Array.isArray(state.allSemesters) && state.allSemesters.length > 0
      ? state.allSemesters
      : [{ value: state.currentSemesterId || 'default', label: '' }];
    for (const sem of sems) {
      try {
        const raw = await invoke('load_courses_cache', {
          semesterId: String(sem.value),
          accountKey: state.accountKey,
        });
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        const courses = Array.isArray(parsed?.courses) ? parsed.courses : [];
        const semLabel = sem.label || sem.text || (sem.value === '16' ? '2025-2026第一学期' : sem.value === '17' ? '2025-2026第二学期' : sem.value === '18' ? '2026-2027第一学期' : `学期${sem.value}`);
        for (const c of courses) {
          if (!crossSemesterIndex.byCourseName.has(c.courseName)) {
            crossSemesterIndex.byCourseName.set(c.courseName, c);
          }
          for (const s of c.sessions || []) {
            for (const p of getSessionPlayablePeriods(s)) {
              const pid = String(p.id || '');
              if (pid) {
                crossSemesterIndex.byLiveId.set(pid, {
                  semLabel,
                  courseName: c.courseName,
                  week: s.week,
                  weekDay: s.weekDay,
                  jie: p.jie || '',
                  sectionLabel: s.sectionLabel || '',
                });
              }
            }
          }
        }
      } catch {}
    }
    crossSemesterIndex.loaded = true;
    return crossSemesterIndex;
  }

  function buildLiveLookupForCourse(course, fallbackCourseName = '') {
    let target = course;
    if ((!target || !target.sessions?.length) && fallbackCourseName) {
      target = crossSemesterIndex.byCourseName.get(fallbackCourseName) || null;
    }
    const map = new Map();
    if (!target) return map;
    for (const s of target.sessions || []) {
      const periods = getSessionPlayablePeriods(s);
      for (const p of periods) {
        const pid = String(p.id);
        if (p.jie) map.set(`${s.week}_${p.jie}`, pid);
        if (!map.has(String(s.week))) map.set(String(s.week), pid);
        if (!map.has('default')) map.set('default', pid);
      }
    }
    return map;
  }

  function cueTimeToSeconds(ts) {
    const parts = String(ts || '').trim().split(':').map(Number);
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  }

  function cleanSubtitleText(raw) {
    let t = String(raw || '').trim();
    if (!t) return '';
    // Safe light denoising: drop standalone vocal fillers and collapse immediate short repeats
    t = t.replace(/(?:^|[\s，。；、])(?:嗯+|啊+|呃+|额+|哦+|哎+)(?=[\s，。；、]|$)/g, ' ');
    t = t.replace(/(\S{1,4})(?:\s+\1)+/g, '$1');
    return t.replace(/\s+/g, ' ').trim();
  }

  function normalizeForMatch(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, '');
  }

  function makeBigrams(normStr) {
    const set = new Set();
    for (let i = 0; i < normStr.length - 1; i++) {
      set.add(normStr.slice(i, i + 2));
    }
    return set;
  }

  function resolveQuoteToTimestamp(quote, cueIndex) {
    if (!quote || !Array.isArray(cueIndex) || cueIndex.length === 0) return null;
    const qNorm = normalizeForMatch(quote);
    if (qNorm.length < 3) return null;

    // Pass 1: exact substring match on single cue or pair of adjacent cues (same period)
    for (let i = 0; i < cueIndex.length; i++) {
      const c = cueIndex[i];
      if (c.norm && c.norm.includes(qNorm)) {
        return c;
      }
      if (i + 1 < cueIndex.length && cueIndex[i + 1].liveId === c.liveId) {
        const pairNorm = `${c.norm}${cueIndex[i + 1].norm}`;
        if (pairNorm.includes(qNorm)) {
          return c;
        }
      }
    }

    // Pass 2: 2-gram overlap sliding window scoring (handles minor ASR differences)
    const qBigrams = makeBigrams(qNorm);
    if (qBigrams.size === 0) return null;
    let best = null;
    let bestScore = 0;
    for (let i = 0; i < cueIndex.length; i++) {
      const c = cueIndex[i];
      let winNorm = c.norm;
      if (i + 1 < cueIndex.length && cueIndex[i + 1].liveId === c.liveId) {
        winNorm += cueIndex[i + 1].norm;
      }
      if (!winNorm) continue;
      let hit = 0;
      for (const bg of qBigrams) {
        if (winNorm.includes(bg)) hit += 1;
      }
      const score = hit / qBigrams.size;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return bestScore >= 0.35 ? best : null;
  }

  function replaceQuotesWithTimestamps(mdText, cueIndex) {
    if (!mdText || !Array.isArray(cueIndex) || cueIndex.length === 0) return mdText;
    return String(mdText).replace(/\[\s*原文\s*[:：]\s*([^\]\n]+?)\s*\]/g, (_full, quote) => {
      const hit = resolveQuoteToTimestamp(quote, cueIndex);
      if (!hit) return '';
      const jiePart = hit.jie ? `第${hit.jie}节` : '';
      return `[第${hit.week}周${jiePart} ${hit.time}]`;
    });
  }

  async function collectSubtitlesForSelection(course, selectedIds, onProgress, _mode = 'extract') {
    const chosen = course.sessions
      .filter((s) => selectedIds.includes(String(s.primaryId)))
      .sort((a, b) => (a.startTs && b.startTs ? a.startTs - b.startTs : (a.week - b.week) || (a.weekDay - b.weekDay)));

    const formatCuesPure = (cues) =>
      cues.map((c) => cleanSubtitleText(c.text)).filter(Boolean).join(' ');

    const blocks = [];
    const items = [];
    const partialWarnings = [];
    const cueIndex = [];
    for (let i = 0; i < chosen.length; i++) {
      const s = chosen[i];
      const periods = getSessionPlayablePeriods(s);
      const label = `第${s.week}周${s.sectionLabel || ''}`;
      const subParts = [];
      const lessonCues = [];
      for (let pi = 0; pi < periods.length; pi++) {
        const p = periods[pi];
        const pLabel = p.jie ? `第${s.week}周第${p.jie}节` : label;
        const pct = Math.min(92, Math.max(1, Math.round(((i + (pi + 0.5) / Math.max(1, periods.length)) / Math.max(1, chosen.length)) * 90)));
        onProgress(`正在读取字幕 ${i + 1}/${chosen.length}（${pLabel} ${pi + 1}/${periods.length}）…`, { current: i + 1, total: chosen.length, pct });
        const resp = await sendRuntimeMessage({ type: 'XRH_FETCH_SUBTITLE_FOR_LIVE', liveId: p.id });
        if (resp?.ok && resp.hasSubtitle && resp.vtt) {
          const cues = parseVtt(resp.vtt);
          if (cues.length > 0) {
            const pTime = p.timeStr ? ` ${p.timeStr}` : '';
            subParts.push(`--- ${pLabel}${pTime} ---\n${formatCuesPure(cues)}`);
            for (const c of cues) {
              const entry = {
                liveId: String(p.id),
                week: s.week,
                jie: p.jie || '',
                time: c.time,
                sec: cueTimeToSeconds(c.time),
                text: c.text,
                norm: normalizeForMatch(c.text),
              };
              lessonCues.push(entry);
              cueIndex.push(entry);
            }
          }
        }
      }
      if (subParts.length > 0) {
        if (subParts.length < periods.length) {
          partialWarnings.push(`${label}（仅 ${subParts.length}/${periods.length} 小节有字幕）`);
        }
        const block = `=== ${label}（${s.dateStr || ''} ${s.place || ''}，共 ${subParts.length}/${periods.length} 小节）===\n${subParts.join('\n\n')}`;
        blocks.push(block);
        items.push({ session: s, liveId: String(s.primaryId), label, block, charLen: block.length, cues: lessonCues });
      }
    }
    return { blocks, items, count: chosen.length, partialWarnings, cueIndex };
  }

  function updateTaskChipDom(kind, task) {
    const chip = root.querySelector(`[data-ai-task-chip="${kind}:${task.id}"]`);
    if (!chip) return;
    chip.className = `xrh-ai-task-chip is-${task.status}${task.isFocused ? ' is-focused' : ''}`;
    const meta = chip.querySelector('.xrh-ai-task-meta');
    if (meta) {
      if (task.status === 'pending') meta.textContent = '排队中';
      else if (task.status === 'running') meta.textContent = `${task.chars || 0} 字 · ${task.tokPerSec || 0} tok/s`;
      else if (task.status === 'done') meta.textContent = `已完成 · ${Math.round((task.elapsedSec || 0) * 10) / 10}s`;
      else if (task.status === 'cancelled') meta.textContent = '已取消';
      else meta.textContent = '失败';
    }
  }

  function syncFocusedTaskToMod(kind, mod, task) {
    mod.focusedTaskId = task.id;
    mod.reasoningMd = task.reasoningMd || '';
    mod.resultMd = task.resultMd || '';
    mod.reasoningOpen = task.reasoningOpen ?? (Boolean(task.reasoningMd) && !task.resultMd);
    mod.reasonAutoCollapsed = Boolean(task.reasonAutoCollapsed);
    mod.liveTokPerSec = task.tokPerSec || 0;
    for (const q of mod.queue || []) q.isFocused = q.id === task.id;
  }

  function getGeneratedLiveIdsForCourse(kind, course) {
    const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
    const set = new Set();
    if (!course) return set;
    for (const h of mod.history || []) {
      if (h.courseName === course.courseName && Array.isArray(h.liveIds)) {
        for (const id of h.liveIds) set.add(String(id));
      }
    }
    return set;
  }

  function openDuplicateLessonModal(dupCount, newCount, options = {}) {
    const onlyNewLabel = options.onlyNewLabel || `仅生成未完成的（${newCount}）`;
    const overwriteLabel = options.overwriteLabel || '覆盖重新生成';
    const keepLabel = options.keepLabel || '保留旧记录并新增';
    return new Promise((resolve) => {
      document.getElementById('xrh-ai-dup-modal')?.remove();
      const back = document.createElement('div');
      back.id = 'xrh-ai-dup-modal';
      back.className = 'xrh-alert-backdrop';
      back.innerHTML = `
        <div class="xrh-alert-dialog xrh-alert-dialog-wide" role="dialog" aria-modal="true">
          <div class="xrh-alert-title">发现 ${dupCount} 节已生成过记录</div>
          <div class="xrh-alert-desc">${newCount > 0 ? `当前共选中 ${dupCount + newCount} 节，其中 ${newCount} 节尚未生成，${dupCount} 节已有历史记录。` : `当前选中的 ${dupCount} 节课均已有历史记录。`}请选择处理方式：</div>
          <div class="xrh-alert-actions xrh-alert-actions-dup">
            ${newCount > 0 ? `<button type="button" class="xrh-btn xrh-btn-primary" data-dup-act="only_new">${escapeHtml(onlyNewLabel)}</button>` : ''}
            <button type="button" class="xrh-btn xrh-btn-danger" data-dup-act="overwrite">${escapeHtml(overwriteLabel)}</button>
            <button type="button" class="xrh-btn" data-dup-act="keep">${escapeHtml(keepLabel)}</button>
            <button type="button" class="xrh-btn xrh-alert-cancel" data-dup-act="cancel">取消</button>
          </div>
        </div>`;
      document.body.appendChild(back);
      const close = (val) => {
        back.remove();
        resolve(val);
      };
      back.addEventListener('click', (e) => {
        if (e.target === back) close('cancel');
      });
      back.querySelectorAll('[data-dup-act]').forEach((b) => {
        b.addEventListener('click', () => close(b.dataset.dupAct));
      });
    });
  }

  // ==================== PPT 图文对照数据准备 ====================
  function xrhPptMapKey(courseName, liveId) {
    return `${courseName || ''}||${liveId}`;
  }
  function xrhPptLoadMap() {
    try { return JSON.parse(localStorage.getItem('xrh_ai_ppt_map') || '{}') || {}; } catch { return {}; }
  }
  function xrhPptSaveMapEntry(courseName, liveId, manifestPath) {
    try {
      const m = xrhPptLoadMap();
      m[xrhPptMapKey(courseName, liveId)] = manifestPath;
      localStorage.setItem('xrh_ai_ppt_map', JSON.stringify(m));
    } catch {}
  }
  function xrhSharedPptRows(account = state.accountKey) {
    try { return JSON.parse(localStorage.getItem('xrh_shared_ppt_v1_' + (account || 'default')) || '[]') || []; } catch { return []; }
  }
  function xrhSharedPptPut(row, account = state.accountKey) {
    if (!row?.manifestPath || !row.liveId) return;
    try {
      const rows = xrhSharedPptRows(account);
      const i = rows.findIndex(r => r.manifestPath === row.manifestPath && String(r.liveId) === String(row.liveId));
      const merged = {...(i >= 0 ? rows[i] : {}), ...row};
      merged.id = 'shared:' + merged.liveId + ':' + merged.manifestPath;
      merged.createdAt = merged.createdAt || String(Date.now());
      if (i >= 0) rows.splice(i,1);
      rows.unshift(merged);
      localStorage.setItem('xrh_shared_ppt_v1_' + (account || 'default'), JSON.stringify(rows.slice(0,500)));
    } catch {}
  }
  function xrhSharedPptHistory(nativeRows = []) {
    const rows = xrhSharedPptRows(), keys = new Map();
    const add = r => {
      if (!r?.manifestPath || !r.liveId) return;
      const key = String(r.liveId) + '|' + r.manifestPath;
      const old = keys.get(key);
      keys.set(key, {...old, ...r, nativeIds:[...(old?.nativeIds || []), ...(r.nativeIds || [])]});
    };
    nativeRows.forEach(r => add({...r,nativeIds:[r.id]}));
    rows.forEach(add);
    // Old AI exports stored only the exact course/period-to-manifest association.
    const legacy = xrhPptLoadMap();
    for (const c of state.courses || []) for (const ses of c.sessions || []) for (const p of getSessionPlayablePeriods(ses)) {
      const liveId = String(p.id), manifestPath = legacy[xrhPptMapKey(c.courseName,liveId)];
      if (!manifestPath || keys.has(liveId+'|'+manifestPath)) continue;
      const label = `第${ses.week}周 周${ses.weekDay} 第${p.jie || ses.primaryJie || '?'}节`;
      const pdf = xrhAutoPptHistory().find(r => r.courseName === c.courseName && (r.liveId === liveId || String(r.pdfPath || '').includes('-'+liveId+'-AI-PPT-')));
      const row = {courseName:c.courseName,liveId,label,manifestPath,streamIdx:1,keepBrief:false,source:'ai',slideCount:0,...(pdf ? {pdfPath:pdf.pdfPath,dir:pdf.dir} : {})};
      xrhSharedPptPut(row); add({...row,id:'shared:'+liveId+':'+manifestPath});
    }
    return [...keys.values()].sort((a,b) => Number(b.createdAt || 0)-Number(a.createdAt || 0));
  }
  function xrhForgetSharedPpt(h) {
    try {
      const key = 'xrh_shared_ppt_v1_' + (state.accountKey || 'default');
      localStorage.setItem(key,JSON.stringify(xrhSharedPptRows().filter(r => !(r.manifestPath === h.manifestPath && String(r.liveId) === String(h.liveId)))));
      const map = xrhPptLoadMap();
      for (const k of Object.keys(map)) if (map[k] === h.manifestPath && k.endsWith('||'+h.liveId)) delete map[k];
      localStorage.setItem('xrh_ai_ppt_map',JSON.stringify(map));
    } catch {}
  }
  async function xrhFindReusablePpt(courseName, liveId, streamIdx, keepBrief, nativeRows = []) {
    const candidates = xrhSharedPptHistory(nativeRows).filter(r => String(r.liveId) === String(liveId) && r.courseName === courseName &&
      r.streamIdx === streamIdx && (!keepBrief || r.keepBrief === true));
    for (const row of candidates) {
      try {
        const data = await getInvoke()('load_ppt_manifest',{manifestPath:row.manifestPath});
        const slides = xrhNormalizePptSlides(data?.slides);
        if (!slides.length || slides.some(s=>!s.path)) continue;
        return {row, data, slides};
      } catch {}
    }
    return null;
  }
  function xrhAutoPptHistory() {
    try { return JSON.parse(localStorage.getItem('xrh_auto_ppt_' + (state.accountKey || 'default')) || '[]') || []; } catch { return []; }
  }
  function xrhRecordAutoPpt(courseName, label, result, liveId, manifestPath) {
    if (!result?.pdfPath) return;
    try {
      const rows = xrhAutoPptHistory().filter((r) => r.pdfPath !== result.pdfPath);
      rows.unshift({courseName, label, liveId, manifestPath, pdfPath:result.pdfPath, dir:result.outDir || '', createdAt:Date.now()});
      if (liveId && manifestPath) xrhSharedPptPut({courseName,label,liveId,manifestPath,pdfPath:result.pdfPath,dir:result.outDir || ''});
      localStorage.setItem('xrh_auto_ppt_' + (state.accountKey || 'default'), JSON.stringify(rows.slice(0,200)));
    } catch {}
  }
  function xrhNormalizePptSlides(rawSlides) {
    return (rawSlides || []).map((s) => ({
      id: s.id || s.filename || '',
      path: s.path || '',
      startSec: Number(s.start_sec ?? s.startSec ?? 0) || 0,
      endSec: Number(s.end_sec ?? s.endSec ?? 0) || 0,
      timeLabel: s.time_label || s.timeLabel || '',
      thumb: s.thumb || '',
      isBrief: Boolean(s.is_brief ?? s.isBrief),
    })).filter((s) => s.path || s.thumb);
  }
  function xrhCacheSlidesForSession(session, slides) {
    if (!slides || !slides.length) return;
    if (session?.primaryId != null) xrhAiPptCache[String(session.primaryId)] = slides;
  }
  function xrhRememberPptManifest(session, manifestPath) {
    if (!manifestPath) return;
    if (session?.primaryId != null) xrhAiPptManifestByLive[String(session.primaryId)] = manifestPath;
  }
  function xrhValidPptSlides(liveId) {
    return (xrhAiPptCache[liveId] || []).filter(s => !s.isBrief);
  }
  async function xrhGetPptVisionForLesson(session, slides, mod) {
    const invoke = getInvoke();
    if (!invoke || !slides || !slides.length) return { byIndex: {}, excluded: [] };
    const liveId = String(session.primaryId);
    const manifestPath = xrhAiPptManifestByLive[liveId] || "";
    const cached = xrhAiPptVision[liveId];
    if (cached && cached.manifestPath === manifestPath) return cached;
    try {
      const cfg = await invoke('get_ai_config');
      if (cfg && cfg.visionFollowText === false) {
        const okVision = cfg.visionModel && cfg.visionBaseUrl && (cfg.hasVisionApiKey || cfg.hasApiKey);
        if (!okVision) {
          showToast('尚未配置识图模型：请到 设置 → AI 模型配置 → 识图模型 填写支持图片的模型和 API Key', 'error');
          return { byIndex: {}, excluded: [] };
        }
      }
    } catch {}
    const cacheKey = manifestPath ? 'xrh_ppt_desc_v2_' + manifestPath : '';
    if (cacheKey) {
      try {
        const raw = localStorage.getItem(cacheKey);
        if (raw) {
          const obj = JSON.parse(raw);
          if (obj && obj.byIndex && Object.keys(obj.byIndex).length) {
            xrhAiPptVision[liveId] = {...obj, manifestPath};
            return xrhAiPptVision[liveId];
          }
        }
      } catch {}
    }
    const pathIndices = slides.map((s, i) => s.path && !s.isBrief ? i : -1).filter((i) => i >= 0);
    const paths = pathIndices.map((i) => slides[i].path);
    if (!paths.length) return { byIndex: {}, excluded: [] };
    mod.progressText = `正在用 AI 识图分析 PPT（共 ${paths.length} 张），请稍候…`;
    render();
    try {
      const res = await invoke('ai_filter_ppt_slides', { slides: paths });
      const reasonsCount = res?.reasons ? Object.keys(res.reasons).length : 0;
      if (!res || res.ok === false || reasonsCount === 0) {
        throw new Error(res?.error || '识图模型未返回内容（请确认已配置支持图片的识图模型）');
      }
      const vision = { manifestPath, byIndex: {}, excluded: (res.excludedIndices || []).map((i) => pathIndices[Number(i)]).filter((i) => i !== undefined) };
      for (const [k, v] of Object.entries(res.reasons || {})) {
        if (v && String(v).trim() && pathIndices[Number(k)] !== undefined) vision.byIndex[String(pathIndices[Number(k)])] = String(v).trim();
      }
      xrhAiPptVision[liveId] = vision;
      if (cacheKey) { try { localStorage.setItem(cacheKey, JSON.stringify(vision)); } catch {} }
      return vision;
    } catch (err) {
      showToast(`识图失败，将继续按教师字幕生成：${err}`, 'info');
      return { byIndex: {}, excluded: [] };
    }
  }
  async function xrhGetSlidesForLesson(course, session, mod, idx, total) {
    const invoke = getInvoke();
    if (!invoke) return [];
    const liveId = String(session.primaryId);
    const label = `第${session.week}周${session.sectionLabel || ''}`;
    if (xrhAiPptCache[liveId] && xrhAiPptCache[liveId].length) return xrhAiPptCache[liveId];
    const primaryKey = liveId;
    const nativeRows = await invoke('load_ppt_history',{accountKey:state.accountKey}).catch(()=>[]);
    const reuse = await xrhFindReusablePpt(course.courseName,liveId,1,false,nativeRows);
    if (reuse) {
      xrhCacheSlidesForSession(session,reuse.slides);
      xrhRememberPptManifest(session,reuse.row.manifestPath);
      xrhPptSaveMapEntry(course.courseName,liveId,reuse.row.manifestPath);
      xrhSharedPptPut({...reuse.row,slideCount:reuse.slides.length});
      mod.progressText = `复用已有 PPT（${label}，${reuse.slides.length} 页）`;
      render();
      return reuse.slides;
    }
    mod.progressText = `正在提取 PPT 截图 ${idx + 1}/${total}（${label}）…（视频较长时需要一点时间）`;
    render();
    let unlistenPpt = null;
    try {
      const listen = window.__TAURI__?.event?.listen;
      if (listen) {
        unlistenPpt = await listen('ppt-progress', (ev) => {
          const p = ev?.payload || {};
          if (p.msg) {
            mod.progressText = `提取 PPT（${idx + 1}/${total} ${label}）：${p.msg}`;
            const el = root.querySelector('#xrh-ai-extract-progress');
            if (el) el.textContent = mod.progressText;
          }
        });
      }
    } catch {}
    try {
      const resp = await invoke('fetch_mp4_urls', { liveId, workDetailId: null });
      const urls = Array.isArray(resp?.urls) ? resp.urls : [];
      if (!urls.length) throw new Error(resp?.error || '未获取到视频流地址');
      const mp4Url = urls[1] || urls[0];
      const out = await invoke('start_ppt_preview', { mp4Url, outputName: `AI_${course.courseName}_${label}`, keepBrief: true });
      if (!out?.ok) throw new Error(out?.error || 'PPT 提取失败');
      const slides = xrhNormalizePptSlides(out.slides);
      if (out.manifestPath) {
        xrhPptSaveMapEntry(course.courseName, primaryKey, out.manifestPath);
        xrhRememberPptManifest(session, out.manifestPath);
        xrhSharedPptPut({courseName:course.courseName,liveId,label,manifestPath:out.manifestPath,slideCount:slides.length,streamIdx:1,keepBrief:true,source:'ai'});
      }
      xrhCacheSlidesForSession(session, slides);
      return slides;
    } catch (err) {
      showToast(`「${label}」PPT 截图提取失败：${err}`, 'error');
      return [];
    } finally {
      if (typeof unlistenPpt === 'function') { try { unlistenPpt(); } catch {} }
    }
  }
  async function xrhPreparePptForLessons(course, targetIds, mod, usePptVision = false) {
    const idSet = new Set((targetIds || []).map(String));
    const sessions = (course.sessions || []).filter((s) => idSet.has(String(s.primaryId)));
    sessions.sort((a, b) => (a.week - b.week) || (a.weekDay - b.weekDay));
    const periods = sessions.flatMap((s) => getSessionPlayablePeriods(s).map((p) => ({ ...s, primaryId:p.id, primaryJie:p.jie, periods:[p], sectionLabel:` 周${s.weekDay} 第${p.jie || s.primaryJie || '?'}节` })));
    let saved = 0;
    for (let i = 0; i < periods.length && !mod.cancelled; i++) {
      const s = periods[i];
      const slides = await xrhGetSlidesForLesson(course, s, mod, i, periods.length);
      if (slides && slides.length) {
        if (mod.cancelled) break;
        if (usePptVision) await xrhGetPptVisionForLesson(s, slides, mod);
        if (mod.cancelled) break;
        const liveId = String(s.primaryId);
        const selected = xrhValidPptSlides(liveId);
        const manifestPath = xrhAiPptManifestByLive[liveId];
        try {
          const result = await getInvoke()('export_ppt_from_selection', {
            courseName:course.courseName, manifestPath,
            selectedIds:(selected.length ? selected : slides).map((p) => p.id),
            outputName:sanitizeFilename(`${course.courseName}-第${s.week}周${s.sectionLabel}-${liveId}-AI-PPT-${Date.now()}`),
            customPick:false, vttContent:null
          });
          if (!result?.ok) throw new Error(result?.error || '保存失败');
          saved++;
          xrhRecordAutoPpt(course.courseName, `第${s.week}周${s.sectionLabel}`, result, liveId, manifestPath);
          showToast(`PPT 已保存：${result.pdfPath || result.outDir || ''}`, 'success');
        } catch (err) { showToast(`PPT 自动保存失败：${err}`, 'error'); }
      }
    }
    return saved;
  }

  function xrhPptPromptBlock(it) {
    const lines = [];
    for (const p of getSessionPlayablePeriods(it.session)) {
      const id = String(p.id), vision = xrhAiPptVision[id];
      if (!vision || vision.manifestPath !== (xrhAiPptManifestByLive[id] || '')) continue;
      const excluded = new Set((vision.excluded || []).map(Number));
      (xrhAiPptCache[id] || []).forEach((slide, i) => {
        const desc = vision.byIndex?.[String(i)];
        if (slide.isBrief || excluded.has(i) || !desc) return;
        const anchor = (it.cues || []).find(c => String(c.liveId) === id && c.sec >= slide.startSec && c.sec <= slide.endSec && String(c.text || '').trim().length >= 8);
        lines.push(`[PPT 第${it.session.week}周第${p.jie}节 ${slide.timeLabel || ''}] ${desc}${anchor ? `（对应字幕线索：${String(anchor.text).slice(0, 24)}）` : ''}`);
      });
    }
    return lines.length ? `\n\nPPT 识图补充（仅作为字幕讲解的辅助材料，可能有识别误差）：\n${lines.join('\n')}` : '';
  }

  const EXTRACT_SYSTEM_PROMPT =
    '你是一名细致、务实的大学课程助教。请基于提供的课堂字幕内容，按用户要求的维度提取具体且有价值的提醒信息。\n' +
    '【完整性与防遗漏规则】\n' +
    '1. 请仔细检查**每一小节的开头与结尾段落**，以及课堂中老师**反复强调、语气加重**的地方，教师通常在此布置作业、强调易错点、预告考试范围或说明提交要求。\n' +
    '2. 课堂字幕为语音识别（ASR）生成，可能存在同音错别字或口语化表达（例如："平时成绩/平时分/随堂/签到/点名"、"作业/大作业/习题册/图纸/报告/论文/发邮箱/下周交/截止"、"考不考/重点/会考/常错/易错/扣分/必须掌握/注意/选择/填空/计算/证明"、"不考/跳过/了解即可"）。请结合上下文合理识别，不要因为老师没有直说“考试”二字就漏掉关键考点或易错提醒！\n' +
    '3. 正文将教师口语、提醒融入完整通顺的知识讲解，纠正明显字幕错字，不逐字复读。每项实质要点末尾附 [原文:连续8～15字字幕片段] 供程序定位回放；只选紧扣要点的真实片段，避开语气词、半句话与重复，不在正文复述定位片段，不编造时间戳。\n' +
    '4. 思考时请仅列提纲与关键定位，严禁在思考过程中逐字复述字幕原文。\n' +
    '5. 使用清晰的 Markdown 排版，数学公式请用 `$...$` 或 `$$...$$` 表示；使用完整 LaTeX 命令与配对括号，公式内不混用 Markdown 加粗。';

  const SUMMARY_SYSTEM_PROMPT =
    '你是一名大学课程笔记整理专家。请严格基于提供的课堂字幕内容做全面、结构化的归纳总结，不要遗漏任何主要知识点或教师布置的作业/要求。\n' +
    '【完整性与防遗漏规则】\n' +
    '1. 请同时留意**每一小节的开头与结尾段落**的作业布置、课程通知与下节预告。\n' +
    '2. 根据上下文纠正明显字幕错字，将口语整理成自然、连贯的讲解。只有教师确实强调的要求或提醒才自然注明，不生硬引用零碎原话。\n' +
    '3. 输出结构包含：## 本次内容总览、## 知识大纲、## 核心概念与结论/公式、## 课堂例题与讲解思路、## 课后复习与作业/要求。\n' +
    '4. 思考时请仅列提纲与关键定位，严禁在思考过程中逐字复述字幕原文。\n' +
    '5. 使用清晰的 Markdown 排版，数学公式请用 `$...$` 或 `$$...$$` 表示；使用完整 LaTeX 命令与配对括号，公式内不混用 Markdown 加粗。';

  async function runAiTaskPipeline(kind) {
    if(xrhShareImportBusy){showToast('笔记正在导入，请稍候','info');return;}
    const isExtract = kind === 'extract';
    const mod = isExtract ? state.aiExtract : state.aiSummary;
    const usePpt = isExtract && xrhWantsPpt(mod);
    const usePptVision = Boolean(usePpt && mod.tags?.pptVision);
    const course = state.courses.find((c) => c.key === mod.courseKey);
    const invoke = getInvoke();
    if (!course || !invoke || mod.running) return;
    if (mod.selectedIds.length === 0) {
      mod.error = '请至少选择一节课次';
      render();
      return;
    }

    const chosenDims = [];
    if (isExtract) {
      if (mod.tags.exam) chosenDims.push('考试重点（考点、题型、重点章节、不考内容，以及老师反复强调的核心概念、易错点、常扣分点与必须掌握的内容）');
      if (mod.tags.req) chosenDims.push('课程要求（平时分/实验/期末分数划分、考勤、作业布置与截止时间、格式与规范要求）');
      if (mod.tags.other) chosenDims.push('其他注意事项（调课、答疑、参考书、提交方式、工具/软件/平台使用、时间与进度提醒、下节课预告等）');
      if (usePpt) chosenDims.push('结合 PPT 讲题：依据字幕和题目文字，' + (usePptVision ? '参考 PPT 转写，' : '保留原图，不识图，') + '逐题完整解析条件、方法、公式、推导和结论，保留真实定位。');
      if (mod.customPrompt.trim()) chosenDims.push(`用户自定义重点：${mod.customPrompt.trim()}`);
      if (chosenDims.length === 0) {
        mod.error = '请至少勾选一个提取维度或输入自定义要求';
        render();
        return;
      }
    }

    // Scheme A: check for already-generated lessons before starting
    const genSet = getGeneratedLiveIdsForCourse(kind, course);
    let targetIds = [...mod.selectedIds];
    let dupPolicy = 'keep';
    const dupIds = targetIds.filter((id) => genSet.has(String(id)));
    const newIds = targetIds.filter((id) => !genSet.has(String(id)));
    if (dupIds.length > 0) {
      const choice = await openDuplicateLessonModal(dupIds.length, newIds.length);
      if (choice === 'cancel') return;
      dupPolicy = choice;
      if (choice === 'only_new') targetIds = newIds;
    }
    if (targetIds.length === 0) return;

    const deleteOldHistoryForLiveIds = async (liveIdList) => {
      const idSet = new Set(liveIdList.map(String));
      const toDel = (mod.history || []).filter(
        (h) => h.courseName === course.courseName && Array.isArray(h.liveIds) && h.liveIds.some((lid) => idSet.has(String(lid)))
      );
      for (const h of toDel) {
        await invoke('delete_ai_history', { id: h.id, accountKey: state.accountKey }).catch(() => {});
        mod.history = mod.history.filter((x) => x.id !== h.id);
      }
    };

    mod.running = true;
    mod.preparing = true;
    mod.cancelled = false;
    mod.previewHidden = false;
    mod.error = '';
    mod.queue = [];
    mod.focusedTaskId = null;
    mod.activeStreamIds = [];
    mod.resultMd = '';
    mod.activeHistoryId=null;mod.viewingHistory=false;mod.resultPpt=usePpt;
    mod.reasoningMd = '';
    mod.runningCourseName = course.courseName;
    mod.runningSemesterId = state.currentSemesterId || '';
    mod.progressText = '准备读取选中课次字幕…';
    invoke('reset_ai_cancel').catch(() => {});
    render();
    try {
      if (usePpt) {
        const saved = await xrhPreparePptForLessons(course, targetIds, mod, usePptVision);
        mod.progressText = `已保存 ${saved} 份 PPT PDF，正在读取字幕…`;
        render();
      }
    } catch (err) {
      console.warn('[XRH] PPT 准备失败', err);
    }

    const systemPrompt = isExtract ? EXTRACT_SYSTEM_PROMPT + (usePpt ? '\nPPT 对照详细讲解（优先于抽取规则）：将课堂字幕和实际可得的题目文字编成详尽、准确、可以独立学习的教材式讲义。' + (usePptVision ? '若有 PPT 转写文字，用它核对题干、条件、公式和图示；识别不清或与字幕冲突时说明不确定。' : '没有图片识别时，仅使用教师字幕、用户提供的题目文字和已知条件；缺失的图示或题目条件注明见配图，不得杜撰。') + '每个例题必须使用独立的 **题目** 与 **讲解** 段落（可用 ### 例题：主题 作为标题）。题目整理已知、求什么和条件；讲解应像一篇真正的详细解题解析，而非课堂摘要。开头明确解题目标和思路，解释选择该方法的原因及条件，逐步展示公式来源、代入、变形、推导、计算及结论，解释容易跳步或难理解之处。在不改变原题条件的前提下，根据题目独立完善解析，主动补齐课堂省略的中间过程和必要基础知识。用完整段落和必要数学公式组织内容，信息充分、能让没听课的学生也能独立复现解法；逐题完整解析，不止列结论。先保证正确、完整，再考虑篇幅；不设人为字数上限，不为凑字数重复。非例题按知识脉络详细展开定义、原理、使用条件与例子。老师的讲解先理解再用完整书面语自然融入推导；确有特别强调时才用“老师提醒”等表述，并说明强调的内容和原因。勿将口误、ASR错字、半截句子直接引用；术语可确定时直接用正确术语，不写“字幕中的某词应理解为某词”。已讲清的概念不再附一句老师的同义复述，也勿将自行推导冒充老师原话。全文不用“AI 补充”“AI 解析”“AI 推断”“接下来由 AI”等自我标注、来源说明或专门补充栏目，直接把正确解释融入题目解析。只在题意不足、存在矛盾或结果不确定时简洁说明。题目和主要推导按实际讲解位置各留一处 [原文:连续8～15字字幕片段]，用作隐藏定位而非正文引用，以保留回放和 PPT 配图。不同题目或配图分别定位；不要每句话硬加出处，不要把碎片另列或重复进正文，不编造时间戳。' : '\n本任务仅根据字幕和用户提供的文字，不附加 PPT 图片或图文对照。') : SUMMARY_SYSTEM_PROMPT;
    const buildLessonPrompt = (it) => isExtract
      ? `课程：${course.courseName}\n课次：${it.label}\n\n课堂字幕：\n${it.block}${usePptVision ? xrhPptPromptBlock(it) : ''}\n\n---\n请根据以上字幕${usePptVision ? '及已提供的 PPT 识图补充' : ''}，提取以下维度：\n- ${chosenDims.join('\n- ')}`
      : `课程：${course.courseName}\n课次：${it.label}\n\n全部字幕内容：\n${it.block}`;

    try {
      if (mod.cancelled) throw new Error('__CANCELLED__');
      const cfg = await invoke('get_ai_config').catch(() => ({ concurrency: 3 }));
      const concurrency = Math.max(1, Math.min(5, Number(cfg?.concurrency || 3)));

      const { items, partialWarnings, cueIndex } = await collectSubtitlesForSelection(course, targetIds, (t) => {
        mod.progressText = t;
        const el = root.querySelector(`#xrh-ai-${kind}-progress`);
        if (el) el.textContent = t;
      }, isExtract ? 'extract' : 'summary');

      if (mod.cancelled) throw new Error('__CANCELLED__');
      if (items.length === 0) {
        mod.preparing = false;
        mod.error = isExtract ? '所选课次暂无官方字幕可供分析' : '所选课次暂无官方字幕可供总结';
        mod.running = false;
        render();
        return;
      }
      if (partialWarnings.length > 0) {
        showToast(`注意：${partialWarnings.join('、')} 字幕不完整`, 'info');
      }


      if (dupPolicy === 'overwrite') {
        await deleteOldHistoryForLiveIds(items.map((x) => x.liveId));
      }

      const outputMode = mod.outputMode !== 'merge' && items.length > 1 ? 'per_lesson' : 'merge';
      const reqItems = items.map((it, idx) => ({
        id: `l_${idx}`,
        liveId: String(it.liveId),
        label: it.label,
        title: `${course.courseName} · ${it.label} ${isExtract ? '要点' : '总结'}`,
        userPrompt: buildLessonPrompt(it),
        cues: isExtract
          ? (it.cues || []).map((c) => ({
              liveId: String(c.liveId),
              week: Number(c.week) || 0,
              jie: String(c.jie || ''),
              time: String(c.time || ''),
              norm: String(c.norm || ''),
            }))
          : [],
      }));

      const reducePrefix = isExtract
        ? `课程：${course.courseName}\n\n以下是 ${items.length} 节课分别提取出的要点：`
        : `课程：${course.courseName}\n\n请将以下 ${items.length} 节课的分节笔记整合为一份结构清晰、无遗漏的课程总复习笔记（保留所有核心公式、例题思路与课后作业/要求）：`;
      const reduceSuffix = isExtract
        ? `---\n请按维度合并去重汇总，提取维度：\n- ${chosenDims.join('\n- ')}\n**保留所有作业要求和考试重点；真实 [第X周第Y节 MM:SS] / [原文:...] 出处应就近对应原有讲解，合并重复时间点，每段最多2处，不集中堆在末尾。**${usePpt ? '按课次保留所有例题的完整题干、条件、方法理由、公式来源、逐步推导及结论，不压缩为公式清单。课堂提醒自然融入，不写“AI 补充”等自我标注。' : ''}`
        : '';

      await syncBgAiStatusOnMount();
      if (mod.cancelled) throw new Error('__CANCELLED__');
      mod.preparing = false;
      if(isExtract)localStorage.setItem(xrhPptRunKey(),JSON.stringify({course:course.courseName,at:Date.now(),enabled:usePpt}));
      const st = await invoke('start_bg_ai_batch', {
        req: {
          kind,
          courseName: course.courseName,
          accountKey: state.accountKey,
          outputMode,
          systemPrompt,
          reducePrefix,
          reduceSuffix,
          concurrency,
          items: reqItems,
        },
      });
      applyBgAiBatchStatus(kind, st, false);
      showToast(`已启动后台 AI ${isExtract ? '要点提取' : '归纳总结'}`, 'info');
    } catch (err) {
      const msg = String(err || '');
      mod.preparing = false;
      mod.running = false;
      mod.progressText = '';
      mod.error = msg.includes('__CANCELLED__') ? '' : msg;
      if (mod.error) showToast(mod.error, 'error');
      render();
    }
  }

  let bgAiBatchUnlisten = null;
  let bgAiDeltaUnlisten = null;
  const bgAiStreamState = { extract: {}, summary: {} };

  function applyBgAiBatchStatus(kind, st, showFinishToast = false) {
    if (!st) return;
    const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
    if (mod.preparing) return;
    if(kind==='extract')xrhSyncPptBatch(mod,st);
    const wasRunning = mod.running;
    mod.running = Boolean(st.running);
    mod.progressText = st.progressText || '';
    if (st.courseName) {
      mod.runningCourseName = st.courseName;
      const c = state.courses.find((x) => x.courseName === st.courseName);
      // Only sync mod.courseKey when that course exists in the CURRENT semester (prevents cross-semester hijack!)
      if (c && (!mod.courseKey || (st.running && mod.courseKey !== c.key))) {
        mod.courseKey = c.key;
      }
    }
    if (Array.isArray(st.queue)) {
      const prevMap = new Map((mod.queue || []).map((q) => [q.id, q]));
      mod.queue = st.queue.map((q) => {
        const candidate = prevMap.get(q.id);
        const prev = candidate && candidate.streamId === (q.streamId || '') ? candidate : null;
        const startMs = prev?.streamStartMs || (q.startedAtMs ? Number(q.startedAtMs) : 0);
        return {
          id: q.id,
          streamId: q.streamId || '',
          label: q.label || q.id,
          status: q.status || 'pending',
          chars: q.chars || prev?.chars || 0,
          tokPerSec: q.tokPerSec || prev?.tokPerSec || 0,
          startedAtMs: q.startedAtMs || prev?.startedAtMs || 0,
          streamStartMs: startMs,
          reasoningMd: q.reasoningMd || prev?.reasoningMd || '',
          resultMd: q.resultMd || prev?.resultMd || '',
          reasoningOpen: prev?.reasoningOpen ?? false,
          reasonAutoCollapsed: prev?.reasonAutoCollapsed ?? false,
          elapsedSec: q.elapsedSec || 0,
          error: q.error || '',
          isFocused: prev ? Boolean(prev.isFocused) : false,
        };
      });
      if (mod.queue.length > 0 && !mod.queue.some((q) => q.isFocused)) {
        const prefer = (mod.focusedTaskId && mod.queue.find((q) => q.id === mod.focusedTaskId))
          || mod.queue.find((q) => q.id === 'reduce')
          || mod.queue.find((q) => q.status === 'running')
          || mod.queue[0];
        if (prefer) {
          prefer.isFocused = true;
          mod.focusedTaskId = prefer.id;
        }
      }
      const focused = mod.queue.find((q) => q.isFocused);
      if (focused) {
        mod.resultMd = focused.resultMd || '';
        mod.reasoningMd = focused.reasoningMd || '';
      }
    }
    if (st.resultMd && !st.running) mod.resultMd = st.resultMd;
    // Clear stale error automatically when a new batch is actively running without error
    if (st.running && !st.error) mod.error = '';
    else if (st.error) mod.error = st.error;

    if (wasRunning && !mod.running) {
      loadAiHistories().then(() => { if (state.activeTab === `ai_${kind}` || state.activeTab === 'ai_history') render(); });
      if (showFinishToast) {
        if (st.cancelled) showToast('已取消 AI 生成任务', 'info');
        else if (st.error) showToast(st.error, 'error');
        else showToast(`后台 AI ${kind === 'extract' ? '要点提取' : '归纳总结'}已完成并保存`, 'success');
      }
    }
    if (state.activeTab === `ai_${kind}`) render();
  }

  async function syncBgAiStatusOnMount() {
    const invoke = getInvoke();
    if (!invoke) return;
    const listen = window.__TAURI__?.event?.listen;
    if (listen && !bgAiBatchUnlisten) {
      try {
        bgAiBatchUnlisten = await listen('bg-ai-batch-status', (ev) => {
          const st = ev?.payload;
          if (st?.kind) applyBgAiBatchStatus(st.kind, st, true);
        });
      } catch {}
    }
    if (listen && !bgAiDeltaUnlisten) {
      try {
        const timers = {};
        const schedule = (kind) => {
          if (timers[kind]) return;
          timers[kind] = setTimeout(() => {
            delete timers[kind];
            if (state.activeTab !== `ai_${kind}`) return;
            const mod = kind === 'extract' ? state.aiExtract : state.aiSummary;
            const focused = (mod.queue || []).find((q) => q.isFocused) || (mod.queue || [])[0];
            if (!focused) return;
            const course = state.courses.find((c) => c.key === mod.courseKey);
            const lookup = buildLiveLookupForCourse(course, mod.runningCourseName);
            const reasonEl = root.querySelector(`#xrh-ai-reason-body-${kind}`);
            const reasonTitle = root.querySelector(`#xrh-ai-reason-title-${kind}`);
            const box = root.querySelector(`#xrh-ai-result-${kind}`);
            if (focused.reasoningMd && reasonEl && mod.reasoningOpen) {
              const nearBottom = reasonEl.scrollHeight - reasonEl.scrollTop - reasonEl.clientHeight < 48;
              reasonEl.textContent = focused.reasoningMd;
              if (nearBottom) reasonEl.scrollTop = reasonEl.scrollHeight;
            }
            if (reasonTitle) {
              const spdTxt = focused.tokPerSec > 0 ? ` · ${focused.tokPerSec} tok/s` : '';
              reasonTitle.textContent = focused.resultMd
                ? `已深度思考（${focused.reasoningMd.length} 字）`
                : `正在深度思考…（${focused.reasoningMd.length} 字${spdTxt}）`;
            }
            if (focused.resultMd && box) {
              box.innerHTML = renderMarkdown(focused.resultMd, lookup);
            } else if ((focused.reasoningMd || focused.resultMd) && !box && !reasonEl) {
              render();
            }
            updateTaskChipDom(kind, focused);
          }, 160);
        };
        const estimateTokensMixed = (text) => {
          if (!text) return 0;
          let cjk = 0;
          for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (code >= 0x4e00 && code <= 0x9fff) cjk++;
          }
          const other = Math.max(0, text.length - cjk);
          return (cjk / 1.5) + (other / 3.8);
        };
        bgAiDeltaUnlisten = await listen('ai-stream-delta', (ev) => {
          const p = ev?.payload || {};
          if (!p.streamId || p.done) return;
          for (const k of ['extract', 'summary']) {
            const mod = k === 'extract' ? state.aiExtract : state.aiSummary;
            const task = (mod.queue || []).find((q) => q.streamId === p.streamId);
            if (!task) continue;
            if (!task.streamStartMs) {
              task.streamStartMs = task.startedAtMs ? Number(task.startedAtMs) : Date.now();
            }
            if (p.reasoning) task.reasoningMd = (task.reasoningMd || '') + p.reasoning;
            if (p.delta) task.resultMd = (task.resultMd || '') + p.delta;
            const fullTxt = `${task.reasoningMd || ''}${task.resultMd || ''}`;
            task.chars = fullTxt.length;
            const elapsedSec = Math.max(1.0, (Date.now() - task.streamStartMs) / 1000);
            const estTok = estimateTokensMixed(fullTxt);
            task.tokPerSec = Math.round((estTok / elapsedSec) * 10) / 10;
            if (task.isFocused) {
              mod.reasoningMd = task.reasoningMd || '';
              mod.resultMd = task.resultMd || '';
              mod.liveTokPerSec = task.tokPerSec;
              schedule(k);
            } else {
              updateTaskChipDom(k, task);
            }
          }
        });
      } catch {}
    }
    try {
      const [sExt, sSum] = await Promise.all([
        invoke('get_bg_ai_batch_status', { kind: 'extract' }).catch(() => null),
        invoke('get_bg_ai_batch_status', { kind: 'summary' }).catch(() => null),
      ]);
      if (sExt && (sExt.running || (sExt.finishedAtMs && sExt.finishedAtMs > 0))) applyBgAiBatchStatus('extract', sExt, false);
      if (sSum && (sSum.running || (sSum.finishedAtMs && sSum.finishedAtMs > 0))) applyBgAiBatchStatus('summary', sSum, false);
    } catch {}
  }

  async function exportExternalAiTaskPack(kind) {
    const isExtract = kind === 'extract';
    const mod = isExtract ? state.aiExtract : state.aiSummary;
    if (mod.extExporting) return;
    const course = state.courses.find((c) => c.key === mod.courseKey);
    const invoke = getInvoke();
    if (!course || !invoke || mod.selectedIds.length === 0) {
      showToast('请先选择课程和课次', 'info');
      return;
    }

    // Check for already-generated lessons before exporting (consistent with in-app generation)
    const genSet = getGeneratedLiveIdsForCourse(kind, course);
    let targetIds = [...mod.selectedIds];
    let dupPolicy = 'keep';
    const dupIds = targetIds.filter((id) => genSet.has(String(id)));
    const newIds = targetIds.filter((id) => !genSet.has(String(id)));
    if (dupIds.length > 0) {
      const choice = await openDuplicateLessonModal(dupIds.length, newIds.length, {
        onlyNewLabel: `仅导出未完成的（${newIds.length}）`,
        overwriteLabel: '全部导出（导入时覆盖）',
        keepLabel: '保留旧记录并新增',
      });
      if (choice === 'cancel') return;
      dupPolicy = choice === 'overwrite' ? 'overwrite' : 'keep';
      if (choice === 'only_new') targetIds = newIds;
    }
    if (targetIds.length === 0) return;

    const updateExtProgress = (active, text = '', pct = 0) => {
      mod.extExporting = Boolean(active);
      mod.extExportProgress = text;
      mod.extExportPercent = Math.max(0, Math.min(100, Math.round(pct || 0)));
      const btn = root.querySelector(`[data-ai-ext-export="${kind}"]`);
      if (btn) {
        btn.disabled = mod.extExporting || mod.selectedIds.length === 0;
        btn.textContent = mod.extExporting ? '正在打包…' : '导出给外部 AI';
      }
      const box = root.querySelector(`#xrh-ai-${kind}-ext-progress`);
      if (box) {
        box.style.display = mod.extExporting ? '' : 'none';
        const txtEl = box.querySelector('.xrh-ai-ext-progress-text');
        const fillEl = box.querySelector('.xrh-ai-ext-progress-fill');
        const pctEl = box.querySelector('.xrh-ai-ext-progress-pct');
        if (txtEl) txtEl.textContent = mod.extExportProgress;
        if (fillEl) fillEl.style.width = `${mod.extExportPercent}%`;
        if (pctEl) pctEl.textContent = `${mod.extExportPercent}%`;
      }
    };

    updateExtProgress(true, `准备打包 ${targetIds.length} 节课次…`, 2);
    try {
      const { items } = await collectSubtitlesForSelection(
        course,
        targetIds,
        (msg, meta) => {
          updateExtProgress(true, msg, meta?.pct ?? 10);
        },
        isExtract ? 'extract' : 'summary'
      );
      if (items.length === 0) {
        showToast('所选课次暂无字幕可导出', 'error');
        return;
      }
      updateExtProgress(true, `正在生成压缩包（共 ${items.length} 节），请选择保存位置…`, 96);
      const taskName = isExtract ? '要点提取' : '字幕归纳总结';
      const pptEnabled=isExtract&&xrhWantsPpt(mod);
      const promptGuide = [
        `# 外部 AI 任务操作指南（西电课程回放中心 · ${taskName}）`,
        '',
        '## 任务目标',
        `请根据压缩包中的 \`subtitles.json\`（或 \`subtitles.md\`），为课程 **《${course.courseName}》** 的以下 ${items.length} 节课完成 **${taskName}**。`,
        '',
        '## 内容要求',
        isExtract
          ? '- 按「考试重点」「课程要求」「其他注意事项」提取所有实质性提醒，正文自然转述，勿复读零碎口语；每项实质要点末尾附定位标记 `[原文:连续8～15字字幕片段]`（不要自己编造时间戳，应用会自动回溯转换成原视频跳转按钮）。'
          : '- 输出结构包含：`## 本次内容总览`、`## 知识大纲`、`## 核心概念与结论/公式`、`## 课堂例题与讲解思路`、`## 课后复习与作业/要求`。',
        pptEnabled?'用户明确要求结合 PPT（由应用在导入后按出处匹配图片，不自行编造图片）。':'本任务只使用字幕，不附加 PPT，也不自行编造图片。',
        '- 数学公式请使用标准 LaTeX（`$...$` 或 `$$...$$`）。',
        '',
        '## 引用与内容校验的强制约束',
        '1. 每条 `[原文:...]` 必须是 `subtitles` 中 **8～15 字的逐字连续子串**。完成后必须用脚本逐条做「字符串包含 + 长度」校验，禁止人工抽查代替；任何一条不命中必须修正重验，直到全部通过。',
        '2. 字幕为语音识别（ASR）稿、错字多：**正文按正确术语整理**，但 **`[原文:...]` 内必须保留错字原样**，不得修正。',
        '',
        '## PDF 排版生成要求（独立 Skill）',
        '请下载独立 skill 压缩包并按其中规范生成符合要求的 **两份 PDF 文件**：',
        '- 仓库地址：`https://github.com/muhan-ad/xdyou-course-reply`',
        '- Skill 路径：`skills/study-guide-pdf.zip`',
        '- 直链下载：`https://raw.githubusercontent.com/muhan-ad/xdyou-course-reply/main/skills/study-guide-pdf.zip`',
        '',
        '解压后请先阅读 `study-guide-pdf/SKILL.md` 及 `references/` 中的格式与样式规范，使用其中脚本与模板为本次整理的知识点和考点生成符合 skill 要求的**两份 PDF 文件**。',
        '',
        '## 多任务并行说明',
        '如果本次需要同时处理多个数据包任务（例如同时整理多门课程、或要点提取与字幕归纳总结多个包），你可以开启子 agent 并行处理，提高效率。',
        '',
        '## 执行优先级（优先直接导入应用）',
        '### 方式 A（优先）：直接导入到应用历史',
        '如果你具备本地文件读写权限，请**优先**按以下强制约束将结果直接写入：',
        `\`%LOCALAPPDATA%\\XidianReplayHub\\ai_history_${state.accountKey}.json\``,
        '',
        '1. **【进程检查】** 写入前先检查「西电课程回放中心」进程状态；若应用正在运行且无法确认安全，改为降级为仅交付下方三件套（由用户在应用内导入）。',
        '2. **【备份】** 写入前**必须**将原 `ai_history_*.json` 复制为同目录备份文件（例如 `ai_history_*.json.bak`），并在最终汇报与使用说明中给出备份路径。',
        '3. **【模板对齐（严格核对值类型）】** 先读取一条同 `kind` 的现有记录作为模板，逐字段核对字段名与**值类型**。特别警告：`id`、`createdAt`、`liveIds` 数组元素**全部为字符串（string）**，禁止按常识写成数字！',
        '4. **【最小改动】** 仅在数组头部插入新记录，禁止改动其余已有记录的内容或编码（UTF-8）。',
        '5. **【写后校验与回滚】** 必须验证：JSON 可解析；总条数 = 原条数 + 新增数；新记录每个字段类型与下方样例完全一致。注意**“合法 JSON ≠ 应用可加载”**。校验失败立即用备份回滚。',
        '',
        '#### `ai_history_*.json` 真实记录样例（照抄字段名与类型）',
        '```json',
        '{',
        `  "id": "h_${Date.now()}",`,
        `  "kind": "${kind}",`,
        `  "courseName": "${course.courseName}",`,
        `  "title": "${course.courseName} · ${items[0].label} ${isExtract ? '要点' : '总结'}",`,
        '  "content": "这里填入完整 Markdown 正文（保留 [原文:...] 出处）",',
        `  "createdAt": "${Date.now()}",`,
        `  "liveIds": ["${items[0].liveId}"],`,
        '  "savedPaths": []',
        '}',
        '```',
        '',
        '### 方式 B（兜底）：若无法直接写入应用',
        '跳过直接写盘，确保完整交付下方「必须产出的文件」，用户在应用内点击「导入外部 AI 结果」即可一键导入并自动生成原视频跳转按钮。',
        '',
        '## 必须产出的文件（无论是否已直接导入，都要生成）',
        '1. **导入包**：`external_ai_result.xrhai.json`（严格按下方 JSON 格式，用于应用内一键导入兜底）',
        '2. **使用说明**：`使用说明.md`（简明说明：① 是否已直接导入应用及备份路径；② `external_ai_result.xrhai.json` 如何通过应用「导入外部 AI 结果」按钮导入；③ 两份 PDF 文件的保存位置与内容说明；④ 引用与类型校验结果摘要）',
        '3. **两份 PDF 文件**：严格按照 `study-guide-pdf` skill 的要求生成对应的两份 PDF 文件（重点知识点整理 PDF + 考试考点与掌握水平 PDF）',
        '',
        '### `external_ai_result.xrhai.json` 格式规范',
        '```json',
        '{',
        '  "format": "xrh-external-ai-result",',
        '  "version": 1,',
        `  "kind": "${kind}",`,
        `  "dupPolicy": "${dupPolicy}",`,
        `  "pptEnabled": ${pptEnabled},`,
        `  "courseName": "${course.courseName}",`,
        '  "items": [',
        '    {',
        `      "liveId": "${items[0].liveId}",`,
        `      "label": "${items[0].label}",`,
        `      "title": "${course.courseName} · ${items[0].label} ${isExtract ? '要点' : '总结'}",`,
        '      "content": "这里填入完整 Markdown 正文（保留 [原文:...] 出处）"',
        '    }',
        '  ]',
        '}',
        '```',
        '',
        '## 任务结束后的强制汇报（必须包含这两点）',
        '1. **是否已将数据直接导入到应用内部**（是 / 否 + 原因；若直接写盘，必须同时说明：**写入时应用是否在运行**、**备份文件路径**、**写后校验结果（条数与逐字段类型核对）**）',
        '2. **是否已单独导出交付物**（`external_ai_result.xrhai.json` 导入包 + `使用说明.md` 使用说明 + 按 `study-guide-pdf` skill 生成的两份 PDF 文件的保存位置）',
        '',
      ].join('\n');

      const subsJson = JSON.stringify({
        courseName: course.courseName,
        semesterId: state.currentSemesterId || 'default',
        kind,
        dupPolicy,
        pptEnabled,
        items: items.map((it) => ({ liveId: it.liveId, label: it.label, text: it.block })),
      }, null, 2);
      const subsMd = items.map((it) => `# ${it.label}\n\n${it.block}`).join('\n\n---\n\n');

      const res = await invoke('export_external_ai_pack', {
        suggestedName: `${sanitizeFilename(course.courseName)}_${taskName}_外部AI任务包_${items.length}节.zip`,
        promptGuideMd: promptGuide,
        subtitlesJson: subsJson,
        subtitlesMd: subsMd,
      });
      if (res?.ok) {
        updateExtProgress(true, '导出完成', 100);
        showToast(res.message || '导出外部 AI 任务包成功', 'success');
      }
    } catch (err) {
      showToast(`导出任务包失败：${err}`, 'error');
    } finally {
      updateExtProgress(false, '', 0);
    }
  }

  async function resolveQuotesForCourseContent(courseName, liveIds, content) {
    const invoke = getInvoke();
    if (!invoke || !content || !content.includes('[原文') || !Array.isArray(liveIds) || liveIds.length === 0) {
      return content;
    }
    const course = state.courses.find((c) => c.courseName === courseName);
    if (!course) return content;
    try {
      const { items } = await collectSubtitlesForSelection(course, liveIds.map(String), () => {}, 'extract');
      const allCues = [];
      for (const it of items || []) {
        for (const c of it.cues || []) {
          allCues.push({
            liveId: String(c.liveId),
            week: Number(c.week) || 0,
            jie: String(c.jie || ''),
            time: String(c.time || ''),
            norm: String(c.norm || ''),
          });
        }
      }
      if (allCues.length === 0) return content;
      const resolved = await invoke('resolve_quotes_for_md', { content, cues: allCues });
      return typeof resolved === 'string' && resolved.trim() ? resolved : content;
    } catch {
      return content;
    }
  }

  async function importExternalAiResultPack(kind) {
    const invoke = getInvoke();
    if (!invoke) return;
    try {
      const data = await invoke('pick_and_read_external_ai_result');
      if (!data) return;
      const items = Array.isArray(data.items) ? data.items : [];
      if (items.length === 0) {
        showToast('结果包中没有可导入的 items 记录', 'error');
        return;
      }
      const targetKind = data.kind === 'summary' || data.kind === 'extract' ? data.kind : kind;
      const targetMod = targetKind === 'extract' ? state.aiExtract : state.aiSummary;
      const courseName = String(data.courseName || state.courses.find((c) => c.key === targetMod.courseKey)?.courseName || '课程');
      const shouldOverwrite = data.dupPolicy === 'overwrite';
      let savedCount = 0;
      for (const it of items) {
        let content = String(it.content || '').trim();
        if (!content) continue;
        const liveIds = it.liveId ? [String(it.liveId)] : (Array.isArray(it.liveIds) ? it.liveIds.map(String) : []);
        if (content.includes('[原文') && liveIds.length > 0) {
          content = await resolveQuotesForCourseContent(courseName, liveIds, content);
        }
        if (shouldOverwrite && liveIds.length > 0) {
          const idSet = new Set(liveIds.map(String));
          const toDel = (targetMod.history || []).filter(
            (h) => h.courseName === courseName && Array.isArray(h.liveIds) && h.liveIds.some((lid) => idSet.has(String(lid)))
          );
          for (const h of toDel) {
            await invoke('delete_ai_history', { id: h.id, accountKey: state.accountKey }).catch(() => {});
            targetMod.history = targetMod.history.filter((x) => x.id !== h.id);
          }
        }
        const title = String(it.title || `${courseName} · ${it.label || '外部AI'} ${targetKind === 'extract' ? '要点' : '总结'}`);
        const saved = await invoke('save_ai_history', {
          kind: targetKind,
          courseName,
          title,
          content,
          accountKey: state.accountKey,
          liveIds,
        });
        if(saved?.id&&targetKind==='extract')xrhSetPptPolicy([saved.id],data.pptEnabled===true);
        savedCount++;
      }
      await loadAiHistories();
      showToast(`已成功导入 ${savedCount} 条外部 AI 结果到「历史管理」`, 'success');
      render();
    } catch (err) {
      showToast(`导入外部 AI 结果失败：${err}`, 'error');
    }
  }

  function runAiExtractTask() {
    return runAiTaskPipeline('extract');
  }

  function runAiSummaryTask() {
    return runAiTaskPipeline('summary');
  }

  // ==================== Video Download Modal (Range 4-thread + Side-by-Side / Single) ====================
  let bgDlUnlisten = null;
  async function openHomeVideoDownloadModal(course) {
    if (!course) return;
    document.getElementById('xrh-home-dl-vid-modal')?.remove();
    const invoke = getInvoke();
    if (!invoke) return;

    let saveDir = '';
    let ffInfo = { installed: false, path: '' };
    let dlStatus = { running: false, pct: 0, stage: '', speedMb: 0 };
    try {
      [saveDir, ffInfo, dlStatus] = await Promise.all([
        invoke('get_course_ppt_dir', { courseName: course.courseName }).then((d) => d || invoke('get_default_save_dir')).catch(() => ''),
        invoke('check_ffmpeg_status').catch(() => ({ installed: false, path: '' })),
        invoke('get_bg_video_download_status').catch(() => ({ running: false })),
      ]);
    } catch {}

    const targets = [];
    const seenVidIds = new Set();
    for (const s of course.sessions) {
      if (s.status !== 2) continue;
      for (const p of getSessionPlayablePeriods(s)) {
        const lid = String(p.id);
        const disp = `第${s.week}周 ${WEEKDAY_NAMES[s.weekDay] || ''} ${p.jie ? `第${p.jie}节` : s.sectionLabel || ''}`.trim();
        if (seenVidIds.has(lid) || seenVidIds.has(`d:${disp}`)) continue;
        seenVidIds.add(lid);
        seenVidIds.add(`d:${disp}`);
        const t = `第${s.week}周_${WEEKDAY_NAMES[s.weekDay] || ''}${p.jie ? `_第${p.jie}节` : ''}`;
        targets.push({ liveId: lid, label: t, display: disp });
      }
    }
    if (targets.length === 0) {
      showToast(`「${course.courseName}」暂无可下载回放`, 'error');
      return;
    }

    let selectedIds = new Set([targets[0].liveId]);
    let layout = 'side_by_side';
    let streams = new Set([0, 1]);
    let includeSub = true;
    let pvOpen = false;
    let pvLoading = false;
    let pvLiveId = '';
    let pvUrls = [];
    let pvError = '';

    const loadPreviewUrls = async (targetLiveId) => {
      const lid = String(targetLiveId || '');
      if (!lid) return;
      pvOpen = true;
      pvLoading = true;
      pvError = '';
      pvLiveId = lid;
      if (document.getElementById('xrh-home-dl-vid-modal')) renderModal();
      try {
        const resp = await invoke('fetch_mp4_urls', { liveId: lid });
        pvUrls = Array.isArray(resp?.urls) ? resp.urls : [];
        if (pvUrls.length === 0) pvError = '未获取到该课次视频流地址';
      } catch (err) {
        pvUrls = [];
        pvError = `获取预览失败：${err}`;
      } finally {
        pvLoading = false;
        if (document.getElementById('xrh-home-dl-vid-modal')) renderModal();
      }
    };

    const renderPreviewBlock = () => {
      if (!pvOpen) return '';
      if (pvLoading) {
        return `<div style="margin-bottom:10px;padding:18px;border-radius:10px;background:#0f172a;color:#cbd5e1;font-size:12px;text-align:center;">正在获取画面预览…</div>`;
      }
      if (pvError) {
        return `<div style="margin-bottom:10px;padding:12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:12px;">${escapeHtml(pvError)}</div>`;
      }
      const picked = [...streams].sort((a, b) => a - b).filter((i) => pvUrls[i]);
      const displayIdx = layout === 'single' ? picked.slice(0, 1) : picked;
      if (displayIdx.length === 0) {
        return `<div style="margin-bottom:10px;padding:14px;border-radius:10px;background:#f4f4f5;border:1px solid #e4e4e7;color:#52525b;font-size:12px;text-align:center;">当前勾选的画面路数不存在（该课次共检测到 ${pvUrls.length} 路视频流）</div>`;
      }
      return `
        <div style="margin-bottom:10px;display:grid;grid-template-columns:repeat(${displayIdx.length},minmax(0,1fr));gap:8px;background:#09090b;padding:8px;border-radius:10px;">
          ${displayIdx.map((i) => `
            <div style="position:relative;border-radius:6px;overflow:hidden;background:#000;aspect-ratio:16/9;">
              <video muted playsinline controls preload="metadata" src="${escapeHtml(pvUrls[i])}" style="width:100%;height:100%;object-fit:contain;display:block;"></video>
              <span style="position:absolute;left:6px;top:6px;padding:2px 7px;border-radius:999px;background:rgba(9,9,11,0.75);color:#fff;font-size:11px;font-weight:600;pointer-events:none;">第 ${i + 1} 路</span>
            </div>`).join('')}
        </div>`;
    };

    const back = document.createElement('div');
    back.id = 'xrh-home-dl-vid-modal';
    back.className = 'xrh-alert-backdrop';
    document.body.appendChild(back);

    const listen = window.__TAURI__?.event?.listen;
    if (listen && !bgDlUnlisten) {
      try {
        bgDlUnlisten = await listen('bg-dl-status', (ev) => {
          const prevRunning = Boolean(dlStatus.running);
          dlStatus = ev?.payload || dlStatus;
          if (document.getElementById('xrh-home-dl-vid-modal')) {
            const pText = back.querySelector('#xrh-vd-progress-text');
            const pFill = back.querySelector('#xrh-vd-progress-fill');
            if (prevRunning === Boolean(dlStatus.running) && dlStatus.running && pText && pFill) {
              pText.textContent = `(${dlStatus.done || 0}/${dlStatus.total || 0}) ${dlStatus.stage || '正在下载…'}`;
              pFill.style.width = `${Math.min(100, dlStatus.pct || 0)}%`;
            } else {
              renderModal();
            }
          }
          if (!dlStatus.running && dlStatus.finishedAtMs) {
            if (dlStatus.cancelled) showToast('已取消下载', 'info');
            else if (dlStatus.savedFiles?.length > 0) showToast(`已导出 ${dlStatus.savedFiles.length} 个文件`, 'success');
            if (dlStatus.errors?.length > 0) showToast(dlStatus.errors[0], 'error');
          }
        });
      } catch {}
    }

    const renderModal = () => {
      const prevGridScroll = back.querySelector('#xrh-vd-grid')?.scrollTop || 0;
      back.innerHTML = `
        <div class="xrh-alert-dialog" style="width:min(700px,92vw);max-height:86vh;display:flex;flex-direction:column;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <div class="xrh-alert-title" style="margin:0;">下载视频 · ${escapeHtml(course.courseName)}</div>
            <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-vd-close">关闭</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:10px;">
            <div class="xrh-ai-mode-seg">
              <button type="button" class="xrh-ai-mode-btn ${layout === 'side_by_side' ? 'is-active' : ''}" data-vd-layout="side_by_side">左右并排（默认）</button>
              <button type="button" class="xrh-ai-mode-btn ${layout === 'single' ? 'is-active' : ''}" data-vd-layout="single">单屏幕</button>
            </div>
            <label style="font-size:12.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" data-vd-stream="0" ${streams.has(0) ? 'checked' : ''} /> 第1路(教师)</label>
            <label style="font-size:12.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" data-vd-stream="1" ${streams.has(1) ? 'checked' : ''} /> 第2路(PPT)</label>
            <label style="font-size:12.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" data-vd-stream="2" ${streams.has(2) ? 'checked' : ''} /> 第3路(全景)</label>
            <div style="margin-left:auto;display:inline-flex;gap:6px;">
              ${pvOpen
                ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-vd-pv-refresh" ${pvLoading || selectedIds.size === 0 ? 'disabled' : ''}>刷新预览</button>
                   <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-vd-pv-close">关闭预览</button>`
                : `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-vd-pv-open" ${selectedIds.size === 0 ? 'disabled' : ''}>预览屏幕</button>`
              }
            </div>
          </div>
          ${renderPreviewBlock()}
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px;font-size:12px;color:#52525b;">
            <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="xrh-vd-sub" ${includeSub ? 'checked' : ''} /> 同时下载同名字幕 .vtt</label>
            <div style="display:inline-flex;align-items:center;gap:6px;">
              <span>${ffInfo.installed ? 'ffmpeg 已就绪（NVENC 极速合并）' : '未安装 ffmpeg（将分别保存左右屏 MP4）'}</span>
              ${!ffInfo.installed ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-vd-ff-install">一键安装 ffmpeg</button>` : ''}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
            <input class="xrh-search" style="flex:1;height:32px;font-size:12px;" readonly value="${escapeHtml(saveDir || '使用默认下载目录')}" />
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-vd-pick-dir">更改位置…</button>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-size:12px;">
            <span>选择小节（已选 ${selectedIds.size} / ${targets.length}）</span>
            <div style="display:flex;gap:6px;">
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-vd-all">全选</button>
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-vd-none">清空</button>
            </div>
          </div>
          <div id="xrh-vd-grid" style="flex:1;overflow-y:auto;max-height:230px;display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:6px;padding:4px 2px;border:1px solid #e4e4e7;border-radius:8px;background:#fafafa;">
            ${targets.map((t) => `<label class="xrh-ai-ses-chip ${selectedIds.has(t.liveId) ? 'is-checked' : ''}" style="font-size:12px;"><input type="checkbox" data-vd-id="${escapeHtml(t.liveId)}" ${selectedIds.has(t.liveId) ? 'checked' : ''} /><span>${escapeHtml(t.display)}</span></label>`).join('')}
          </div>
          ${
            dlStatus.running
              ? `<div class="xrh-inline-progress" style="margin-top:10px;">
                   <span class="xrh-progress-text" id="xrh-vd-progress-text">(${dlStatus.done || 0}/${dlStatus.total || 0}) ${escapeHtml(dlStatus.stage || '正在下载…')}</span>
                   <div class="xrh-progress-bar"><div class="xrh-progress-fill" id="xrh-vd-progress-fill" style="width:${Math.min(100, dlStatus.pct || 0)}%"></div></div>
                 </div>`
              : ''
          }
          <div class="xrh-alert-actions" style="margin-top:12px;">
            ${dlStatus.running ? `<button type="button" class="xrh-btn xrh-btn-danger" id="xrh-vd-cancel">取消下载</button>` : ''}
            <button type="button" class="xrh-btn xrh-btn-primary" id="xrh-vd-start" ${dlStatus.running || selectedIds.size === 0 ? 'disabled' : ''}>${dlStatus.running ? '正在后台下载…' : `开始下载 (${selectedIds.size})`}</button>
          </div>
        </div>`;

      back.querySelector('#xrh-vd-close')?.addEventListener('click', () => back.remove());
      if (prevGridScroll > 0) {
        const gEl = back.querySelector('#xrh-vd-grid');
        if (gEl) gEl.scrollTop = prevGridScroll;
      }
      back.querySelector('#xrh-vd-pv-open')?.addEventListener('click', () => loadPreviewUrls([...selectedIds][0] || targets[0].liveId));
      back.querySelector('#xrh-vd-pv-refresh')?.addEventListener('click', () => loadPreviewUrls([...selectedIds][0] || pvLiveId || targets[0].liveId));
      back.querySelector('#xrh-vd-pv-close')?.addEventListener('click', () => { pvOpen = false; renderModal(); });
      back.querySelectorAll('[data-vd-layout]').forEach((b) => b.addEventListener('click', () => { layout = b.dataset.vdLayout; renderModal(); }));
      back.querySelectorAll('[data-vd-stream]').forEach((cb) => cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.vdStream);
        if (cb.checked) streams.add(idx); else if (streams.size > 1) streams.delete(idx);
        renderModal();
      }));
      back.querySelector('#xrh-vd-sub')?.addEventListener('change', (e) => { includeSub = e.target.checked; });
      back.querySelector('#xrh-vd-pick-dir')?.addEventListener('click', async () => {
        const d = await invoke('pick_default_save_dir').catch(() => '');
        if (d) { saveDir = d; renderModal(); }
      });
      back.querySelector('#xrh-vd-ff-install')?.addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        ev.currentTarget.textContent = '安装中…';
        try {
          const r = await invoke('install_ffmpeg');
          showToast(r?.message || 'ffmpeg 安装成功', 'success');
          ffInfo = await invoke('check_ffmpeg_status').catch(() => ffInfo);
        } catch (err) {
          showToast(String(err), 'error');
        }
        renderModal();
      });
      back.querySelector('#xrh-vd-all')?.addEventListener('click', () => { selectedIds = new Set(targets.map((t) => t.liveId)); renderModal(); });
      back.querySelector('#xrh-vd-none')?.addEventListener('click', () => { selectedIds.clear(); renderModal(); });
      back.querySelectorAll('[data-vd-id]').forEach((cb) => cb.addEventListener('change', () => {
        if (cb.checked) selectedIds.add(cb.dataset.vdId); else selectedIds.delete(cb.dataset.vdId);
        renderModal();
      }));
      back.querySelector('#xrh-vd-cancel')?.addEventListener('click', () => {
        invoke('cancel_bg_video_download').catch(() => {});
      });
      back.querySelector('#xrh-vd-start')?.addEventListener('click', async () => {
        if (!saveDir) {
          const d = await invoke('pick_default_save_dir').catch(() => '');
          if (!d) return;
          saveDir = d;
        }
        const pickedTargets = targets.filter((t) => selectedIds.has(t.liveId)).map((t) => ({
          liveId: t.liveId,
          label: t.label,
          streamIndices: [...streams].sort((a, b) => a - b),
        }));
        try {
          dlStatus = await invoke('start_bg_video_download', {
            courseName: course.courseName,
            saveDir,
            layout,
            includeSubtitle: includeSub,
            items: pickedTargets,
          });
          showToast(`已启动后台视频下载（共 ${pickedTargets.length} 个小节，切换页面不中断）`, 'info');
          renderModal();
        } catch (err) {
          showToast(String(err), 'error');
        }
      });
    };

    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    renderModal();
  }

  // ==================== Standalone Audio Track Export Modal (Lossless .m4a copy) ====================
  let bgAudUnlisten = null;
  async function openHomeAudioExportModal(course) {
    if (!course) return;
    document.getElementById('xrh-home-dl-aud-modal')?.remove();
    const invoke = getInvoke();
    if (!invoke) return;

    let [saveDir, ffInfo, dlStatus] = await Promise.all([
      invoke('get_default_save_dir').catch(() => ''),
      invoke('check_ffmpeg_status').catch(() => ({ installed: false, path: '' })),
      invoke('get_bg_video_download_status').catch(() => ({ running: false })),
    ]);

    const targets = [];
    const seenAudIds = new Set();
    for (const s of course.sessions || []) {
      if (s.status !== 2) continue;
      const plist = Array.isArray(s.periods) && s.periods.length > 0
        ? s.periods
        : (s.primaryId ? [{ id: s.primaryId, jie: s.primaryJie }] : []);
      for (const p of plist) {
        if (!p.id) continue;
        const lid = String(p.id);
        const disp = `第${s.week}周 ${s.weekDayLabel || ''} 第${p.jie || ''}节`;
        if (seenAudIds.has(lid) || seenAudIds.has(`d:${disp}`)) continue;
        seenAudIds.add(lid);
        seenAudIds.add(`d:${disp}`);
        targets.push({
          liveId: lid,
          label: `第${s.week}周_${s.weekDayLabel || ''}_第${p.jie || ''}节`,
          display: disp,
        });
      }
    }
    if (targets.length === 0) {
      showToast(`「${course.courseName}」暂无可提取音轨的回放`, 'error');
      return;
    }

    let selectedIds = new Set([targets[0].liveId]);
    let includeSub = false;

    const back = document.createElement('div');
    back.id = 'xrh-home-dl-aud-modal';
    back.className = 'xrh-alert-backdrop';
    document.body.appendChild(back);

    const listen = window.__TAURI__?.event?.listen;
    if (listen && !bgAudUnlisten) {
      try {
        bgAudUnlisten = await listen('bg-dl-status', (ev) => {
          const prevRunning = Boolean(dlStatus.running);
          dlStatus = ev?.payload || dlStatus;
          if (document.getElementById('xrh-home-dl-aud-modal')) {
            const pText = back.querySelector('#xrh-ad-progress-text');
            const pFill = back.querySelector('#xrh-ad-progress-fill');
            if (prevRunning === Boolean(dlStatus.running) && dlStatus.running && pText && pFill) {
              pText.textContent = `(${dlStatus.done || 0}/${dlStatus.total || 0}) ${dlStatus.stage || '正在提取音轨…'}`;
              pFill.style.width = `${Math.min(100, dlStatus.pct || 0)}%`;
            } else {
              renderModal();
            }
          }
          if (!bgDlUnlisten && !dlStatus.running && dlStatus.finishedAtMs) {
            if (dlStatus.cancelled) showToast('已取消音频导出', 'info');
            else if (dlStatus.savedFiles?.length > 0) showToast(`已导出 ${dlStatus.savedFiles.length} 个音频文件`, 'success');
            if (dlStatus.errors?.length > 0) showToast(dlStatus.errors[0], 'error');
          }
        });
      } catch {}
    }

    const renderModal = () => {
      const prevAudScroll = back.querySelector('#xrh-ad-grid')?.scrollTop || 0;
      back.innerHTML = `
        <div class="xrh-alert-dialog" style="width:min(680px,92vw);max-height:86vh;display:flex;flex-direction:column;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <div class="xrh-alert-title" style="margin:0;">导出音频 · ${escapeHtml(course.courseName)}</div>
              <span style="font-size:11px;padding:2px 8px;border-radius:999px;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;font-weight:500;">无损直拷原音轨 .m4a</span>
            </div>
            <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-ad-close">关闭</button>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px;font-size:12px;color:#52525b;">
            <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="xrh-ad-sub" ${includeSub ? 'checked' : ''} /> 同时导出同名字幕 .vtt</label>
            <div style="display:inline-flex;align-items:center;gap:6px;">
              <span>${ffInfo.installed ? 'ffmpeg 已就绪（零重编码直拷）' : '需安装 ffmpeg 才能提取音轨'}</span>
              ${!ffInfo.installed ? `<button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ad-ff-install">一键安装 ffmpeg</button>` : ''}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
            <input class="xrh-search" style="flex:1;height:32px;font-size:12px;" readonly value="${escapeHtml(saveDir || '使用默认下载目录')}" />
            <button type="button" class="xrh-btn xrh-btn-secondary xrh-btn-sm" id="xrh-ad-pick-dir">更改位置…</button>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-size:12px;">
            <span>选择小节（已选 ${selectedIds.size} / ${targets.length}）</span>
            <div style="display:flex;gap:6px;">
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-ad-all">全选</button>
              <button type="button" class="xrh-btn xrh-btn-ghost xrh-btn-sm" id="xrh-ad-none">清空</button>
            </div>
          </div>
          <div id="xrh-ad-grid" style="flex:1;overflow-y:auto;max-height:240px;display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:6px;padding:4px 2px;border:1px solid #e4e4e7;border-radius:8px;background:#fafafa;">
            ${targets.map((t) => `<label class="xrh-ai-ses-chip ${selectedIds.has(t.liveId) ? 'is-checked' : ''}" style="font-size:12px;"><input type="checkbox" data-ad-id="${escapeHtml(t.liveId)}" ${selectedIds.has(t.liveId) ? 'checked' : ''} /><span>${escapeHtml(t.display)}</span></label>`).join('')}
          </div>
          ${
            dlStatus.running
              ? `<div class="xrh-inline-progress" style="margin-top:10px;">
                   <span class="xrh-progress-text" id="xrh-ad-progress-text">(${dlStatus.done || 0}/${dlStatus.total || 0}) ${escapeHtml(dlStatus.stage || '正在提取音轨…')}</span>
                   <div class="xrh-progress-bar"><div class="xrh-progress-fill" id="xrh-ad-progress-fill" style="width:${Math.min(100, dlStatus.pct || 0)}%"></div></div>
                 </div>`
              : ''
          }
          <div class="xrh-alert-actions" style="margin-top:12px;">
            ${dlStatus.running ? `<button type="button" class="xrh-btn xrh-btn-danger" id="xrh-ad-cancel">取消导出</button>` : ''}
            <button type="button" class="xrh-btn xrh-btn-primary" id="xrh-ad-start" ${dlStatus.running || selectedIds.size === 0 || !ffInfo.installed ? 'disabled' : ''}>${dlStatus.running ? '正在后台提取…' : `开始导出音频 (${selectedIds.size})`}</button>
          </div>
        </div>`;

      back.querySelector('#xrh-ad-close')?.addEventListener('click', () => back.remove());
      if (prevAudScroll > 0) {
        const gEl = back.querySelector('#xrh-ad-grid');
        if (gEl) gEl.scrollTop = prevAudScroll;
      }
      back.querySelector('#xrh-ad-sub')?.addEventListener('change', (e) => { includeSub = e.target.checked; });
      back.querySelector('#xrh-ad-pick-dir')?.addEventListener('click', async () => {
        const d = await invoke('pick_default_save_dir').catch(() => '');
        if (d) { saveDir = d; renderModal(); }
      });
      back.querySelector('#xrh-ad-ff-install')?.addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        ev.currentTarget.textContent = '安装中…';
        try {
          const r = await invoke('install_ffmpeg');
          showToast(r?.message || 'ffmpeg 安装成功', 'success');
          ffInfo = await invoke('check_ffmpeg_status').catch(() => ffInfo);
        } catch (err) {
          showToast(String(err), 'error');
        }
        renderModal();
      });
      back.querySelector('#xrh-ad-all')?.addEventListener('click', () => { selectedIds = new Set(targets.map((t) => t.liveId)); renderModal(); });
      back.querySelector('#xrh-ad-none')?.addEventListener('click', () => { selectedIds.clear(); renderModal(); });
      back.querySelectorAll('[data-ad-id]').forEach((cb) => cb.addEventListener('change', () => {
        if (cb.checked) selectedIds.add(cb.dataset.adId); else selectedIds.delete(cb.dataset.adId);
        renderModal();
      }));
      back.querySelector('#xrh-ad-cancel')?.addEventListener('click', () => invoke('cancel_bg_video_download').catch(() => {}));
      back.querySelector('#xrh-ad-start')?.addEventListener('click', async () => {
        if (!saveDir) {
          const d = await invoke('pick_default_save_dir').catch(() => '');
          if (!d) return;
          saveDir = d;
        }
        const pickedTargets = targets.filter((t) => selectedIds.has(t.liveId)).map((t) => ({
          liveId: t.liveId,
          label: t.label,
          streamIndices: [0],
        }));
        try {
          dlStatus = await invoke('start_bg_video_download', {
            courseName: course.courseName,
            saveDir,
            layout: 'audio_only',
            includeSubtitle: includeSub,
            items: pickedTargets,
          });
          showToast(`已启动后台音轨提取（共 ${pickedTargets.length} 个小节，输出 .m4a）`, 'info');
          renderModal();
        } catch (err) {
          showToast(String(err), 'error');
        }
      });
    };

    back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
    renderModal();
  }

