import {english, on, post, t} from '../bridge.js'
import {portraits} from '../wardrobe.js'
import {kinds, species, total} from './records.js'
import {workLink} from './work.js'

const states={
  idle:t('空闲','Idle'), running:t('执行中','Working'), waiting:t('等待确认','Waiting'),
  failed:t('本轮失败','Failed'), jumping:t('本轮完成','Complete')
}
const number=n=>Number.isSafeInteger(n)&&n>=0?n:null
const fmt=n=>n===null?'—':n.toLocaleString(english?'en':'zh-CN')
const chip=(name,label)=>'<button type="button" class="secondary" data-link="'+name+'">'+label+'</button>'
const metric=(name,n)=>'<div><b>'+fmt(n)+'</b><small>'+name+'</small></div>'

// The parent supplies an aggregate only while this panel is open. Ignore
// late snapshots and never include usage, dates or status in a game report.
function clean(raw) {
  const out={date:typeof raw?.date==='string' && /^\d{4}-\d\d-\d\d$/.test(raw.date)?raw.date:''}
  for (const key of ['turns','totalTokens','inputTokens','outputTokens','cacheReadTokens','updatedAt']) out[key]=number(raw?.[key])
  const p=raw?.pet
  if(typeof p?.state==='string' && Object.hasOwn(states,p.state)) {
    out.pet={state:p.state,workingCount:number(p.workingCount),waitingCount:number(p.waitingCount)}
  }
  return out
}

export function agentLink(record,show,regions,targetChanged) {
  const dock=document.getElementById('link-dock')
  const initial=total(record)
  let note='', active=false, includeReport=true, edited=false
  const noteLimit=480
  dock.innerHTML='<div><img alt=""></div><section><strong><i aria-hidden="true"></i>'+t('大肥鱼联络站','Companion')+'<kbd>G</kbd></strong>'+
    '<span id="link-count"></span><section id="link-signal" aria-live="polite"><em data-work-summary hidden></em><em data-work-goal hidden></em></section></section>'
  dock.setAttribute('aria-describedby','link-count link-signal')
  const photo=dock.querySelector('img'),caption=dock.querySelector('#link-count')
  const work=workLink(record,regions,targetChanged)
  function refresh() {
    if(photo.dataset.outfit!==record.outfit) {
      photo.src=portraits[record.outfit]
      photo.dataset.outfit=record.outfit
    }
    const n=total(record)-initial
    const text=t('本次捕捉 '+n+' 只 · 图鉴 '+kinds(record)+'/6',n+' caught · Guide '+kinds(record)+'/6')
    if(caption.textContent!==text)caption.textContent=text
  }

  // Only this scene's local edits travel back to the workspace. A delayed
  // initial restore cannot replace a typed, cleared or still composing note.
  on('station-restore',({note:saved,includeReport:attach})=>{
    if(edited||typeof saved!=='string'||saved.length>noteLimit||typeof attach!=='boolean')return
    note=saved
    includeReport=attach
    if(active){
      document.getElementById('draft').value=note
      document.getElementById('include-report').checked=includeReport
    }
  })

  on('status',({value})=>{
    const data=document.getElementById('agent-summary')
    if(!active||!data)return
    const d=clean(value), p=d.pet
    const when=d.updatedAt!==null&&d.updatedAt>0&&d.updatedAt<8640000000000000
      ?new Date(d.updatedAt).toLocaleString(english?'en':'zh-CN',{hour12:false}):''
    data.innerHTML='<div class="line"><b>'+t('桌宠状态','Companion')+' · '+(p?states[p.state]:t('暂无信号','No signal'))+'</b>'+
      '<small>'+t('全部工作区','All workspaces')+(p?' · '+t('执行 ','Active ')+fmt(p.workingCount)+t(' · 等待 ',' · Waiting ')+fmt(p.waitingCount):'')+'</small></div>'+
      (d.date&&d.totalTokens!==null?
        '<p>'+d.date+t(' UTC · 最近有记录的用量',' UTC · Latest recorded usage')+'</p><div class="stats">'+
        metric(t('对话轮次','Turns'),d.turns)+metric(t('总 Token','Total tokens'),d.totalTokens)+
        metric(t('缓存读取','Cache reads'),d.cacheReadTokens)+metric(t('输入 Token','Input tokens'),d.inputTokens)+
        metric(t('输出 Token','Output tokens'),d.outputTokens)+'</div>':
        '<p>'+t('暂无用量记录。','No usage data available.')+'</p>')+
      (when?'<small>'+t('更新于 ','Updated ')+when+'</small>':'')
  })

  function panel(){
    return `${work.panel()}
      <div class="note">
        <div class="note-title"><label for="draft"><b>${t('给大肥鱼的委托','Ask Dafeiyu')}</b></label>
          <label class="attach"><input type="checkbox" id="include-report">${t('委托附上战报','Include report in request')}</label></div>
        <p>${t('留空时会根据图鉴生成探索建议。填入对话后，确认内容再发送。','Leave blank to ask about your next discovery. Review the draft in chat before sending.')}</p>
        <textarea maxlength="${noteLimit}" rows="3" id="draft" placeholder="${t('例如，下一只昆虫去哪里找？','Where can I find the next insect?')}"></textarea>
        <div class="agent-actions">
          <button type="button" class="primary" data-link="draft">${t('预览委托','Review request')}</button>
          ${chip('task',t('存为待办','Save as task'))}
          ${chip('copy',t('复制委托','Copy request'))}${chip('report',t('复制战报','Copy report'))}
        </div>
        <small>${t('战报只含游戏进度。存为待办时只取委托内容。','Reports contain game progress only. To-dos use just your request.')}</small>
      </div>
      <div id="agent-data">
        <div id="agent-summary" aria-live="polite">${t('正在读取本机摘要…','Loading local summary…')}</div>
        <div class="agent-actions">
          ${chip('back',t('回到工作台','Return to workbench'))}
          ${chip('extensions',t('打开 DSH 扩展','Open extensions'))}
          <small id="review-scope" hidden>${t('选择当前工作区的待确认会话','Choose a session awaiting review in this workspace')}</small>
        </div>
      </div>`
  }
  function observe(value){
    if(active===value)return
    active=value
    if(value){
      work.updatePanel()
      const field=document.getElementById('draft')
      const attach=document.getElementById('include-report')
      attach.checked=includeReport
      field.value=note
      field.oncompositionstart=()=>{edited=true}
      function changed(){
        edited=true
        const next=field.value.slice(0,noteLimit)
        if(field.value!==next)field.value=next
        if(next===note&&includeReport===attach.checked)return
        note=next
        includeReport=attach.checked
        // Send at the input event, including the final edit before a panel switch.
        post('station-note',{note,includeReport})
      }
      attach.onchange=field.oninput=changed
    }
    post('observe',{active})
  }
  document.addEventListener('click',event=>{
    const op=event.target.closest('[data-link]')?.dataset.link
    if(!active||!op)return
    if(op==='sessions'||op==='focus'||op==='task'){work.request(op,note);return}
    if(op==='back'){
      if(work.needsReview())work.request('sessions',note)
      else post('back')
      return
    }
    if(op==='extensions'){post('extensions');return}
    const report=t(
      `我和大肥鱼在《鲸屿捉虫记》捕到 ${total(record)} 只昆虫，发现 ${kinds(record)}/6 种，收获 ${record.score} 星砂。最长连捕 ${record.combo} 只。`,
      `Whale Island · ${total(record)} catches, ${kinds(record)}/6 species, ${record.score} stardust. Best streak: ${record.combo}.`)
    if(op==='report'){post('copy',{text:report});return}
    const missing=species.filter((b,i)=>!record.counts[i]).map(b=>b.name+' ('+b.habit+')')
    const question=missing.length
      ?t('请帮我规划探索路线，还缺 ','Please plan a route to find ')+missing.join(t('、',', '))
      :t('我已集齐图鉴，请设计一个新的连捕挑战。','I completed my field guide. Suggest a new catch challenge.')
    if(op==='draft'||op==='copy')post(op,{text:(includeReport?report+'\n':'')+(note.trim()||question)})
  })
  on('result',({action,ok})=>{
    if(!ok){show(t('操作未完成，请重试。','Could not complete this action. Please retry.'));return}
    if(action==='copy')show(t('已复制','Copied'))
    if(action==='draft')show(t('已填入对话草稿','Added to the chat draft'))
    if(action==='download')show(t('已请求保存文件','Download requested'))
  })
  return {panel,observe,refresh,get target(){return work.target()}}
}
