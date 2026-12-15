import {on, post, t} from '../bridge.js'
import {icon} from './icons.js'
import {species} from './records.js'

const states={
  idle:t('暂无运行中的会话','No active sessions'),running:t('执行中','Working'),
  waiting:t('等待确认','Needs review'),completed:t('本轮完成','Turn complete'),
  failed:t('本轮失败','Turn failed'),stopped:t('本轮已停止','Turn stopped')
}
const skills=[
  t('接续工作','Resume work'),t('拆解计划','Break down a plan'),t('排查问题','Troubleshoot'),
  t('打磨界面','Refine a design'),t('复盘流程','Review a process'),t('验收交付','Check delivery')
]
const count=n=>Number.isSafeInteger(n)&&n>=0?n:0

// The game only knows public control states and a game species. Work details
// and all write confirmations stay in the desktop, outside the scene.
function signal(raw){
  if(typeof raw?.state!=='string'||!Object.hasOwn(states,raw.state))return
  const board=raw.board===true,running=count(raw.running),waiting=count(raw.waiting)
  const out={board,running,waiting,state:waiting?'waiting':raw.state}
  const f=raw.focus
  if(board&&(f?.state==='active'||f?.state==='ready')&&Number.isInteger(f.species)&&f.species>=0&&f.species<5){
    out.focus={state:f.state,species:f.species}
  }
  return out
}

function sessionDescription(work){
  if(!work)return t('正在连接工作台','Connecting to DSH')
  const {state,running,waiting}=work
  if(state==='waiting'&&waiting)return t(waiting+' 个待确认',waiting+' to review')
  if(state==='running'&&running)return t(running+' 个执行中',running+' running')
  return states[state]
}

// Pick a concrete next step. Never copy the chat report, work signals or
// personal data into a new task behind the user's back.
function nextHunt(record,regions){
  const i=record.counts.findIndex(n=>n===0)
  if(i<0)return t('在鲸屿开始 90 秒连捕挑战，尝试连续捕捉 3 只昆虫。','Start a 90-second run on Whale Island and aim for a streak of three.')
  const bug=species[i],region=regions[bug.region]
  return t('去'+region+'捕捉'+bug.name+'，在图鉴里确认收录。','Catch the '+bug.name+' near the '+region+' and check the field guide.')
}

export function skillButton(id){
  return '<button type="button" class="secondary skill" data-act="skill" data-link="skill" data-species="'+id+'">'+
    icon('book')+skills[id]+'<small>'+t('预览提示词','Preview prompt')+'</small>'+icon('back')+'</button>'
}

export function workLink(record,regions,targetChanged){
  const dock=document.getElementById('link-dock')
  const status=dock.querySelector('[data-work-summary]')
  const goal=dock.querySelector('[data-work-goal]')
  const mail=document.getElementById('island-mail')
  let work
  const target=()=>work?.focus?.state==='active'?work.focus.species:-1
  const needsReview=()=>work?.state==='waiting'
  const name=t('大肥鱼联络站','Companion')
  const action=(key,label)=>'<button type="button" data-link="'+key+'" class="secondary">'+label+'</button>'
  function panel(){
    return '<div id="work-panel">'+
      '<div class="work-row"><div><b>'+t('工作会话','DSH sessions')+' · '+t('当前工作区','Current workspace')+'</b><small id="work-state" aria-live="polite"></small></div>'+
      action('sessions',t('查看会话','View sessions'))+'</div>'+
      '<div class="work-row" id="work-mission">'+
        '<div><b id="work-title"></b><small id="work-hint"></small></div>'+
        '<div class="work-actions"><button type="button" class="primary" data-focus="target" hidden disabled></button>'+
        action('focus',t('同行任务','Companion quest'))+'</div>'+
      '</div></div>'
  }
  function updatePanel(){
    const root=document.getElementById('work-panel')
    if(!root)return
    const f=work?.focus,bug=f&&species[f.species],ready=f?.state==='ready'
    const board=work?.board===true
    const task=document.querySelector('#panel [data-link=task]')
    const focus=root.querySelector('[data-link=focus]')
    const warp=root.querySelector('[data-focus=target]')
    const sessions=root.querySelector('[data-link=sessions]')
    const moveFocus=(!board&&(document.activeElement===task||document.activeElement===focus))||
      (document.activeElement===warp&&target()<0)
    const label=sessionDescription(work)
    const line=root.querySelector('#work-state')
    if(line.textContent!==label)line.textContent=label
    root.dataset.workState=work?.state??''
    // The companion summary spans all workspaces. Only the current workspace
    // can offer a precise handoff, independent of when that summary arrives.
    const back=document.querySelector('#agent-data [data-link=back]')
    back.textContent=needsReview()?t('回到工作台处理','Review in workbench'):t('回到工作台','Return to workbench')
    document.getElementById('review-scope').hidden=!needsReview()
    root.querySelector('#work-title').textContent=bug?
      t('同行任务 · ','Quest · ')+bug.name:t('同行任务','Companion quest')
    root.querySelector('#work-hint').textContent=!board?t('任务看板暂不可用','Task board unavailable'):
      ready?t('已捕获，回到待办写下下一步。','Caught! Record the next step on your task.'):
      bug?regions[bug.region]+' · '+bug.habit:
      t('选一条待办，和大肥鱼一起找一只昆虫。','Pair a task with an insect to find together.')
    if(task)task.hidden=task.disabled=!board
    focus.hidden=focus.disabled=!board
    focus.textContent=ready?t('记录下一步','Record next step'):f?t('查看任务','View quest'):t('选择待办','Choose task')
    warp.hidden=warp.disabled=target()<0
    if(target()>=0){
      warp.dataset.act='warp-'+bug.region
      warp.textContent=t('前往','Go to ')+regions[bug.region]
    }else delete warp.dataset.act
    if(moveFocus)(board?focus:sessions).focus({preventScroll:true})
  }
  on('work',({value})=>{
    const before=target()
    work=signal(value)
    const f=work?.focus,bug=f&&species[f.species],ready=f?.state==='ready'
    const label=work&&work.state!=='idle'?sessionDescription(work):''
    const destination=bug?(ready?t('已捕获 · 记录下一步','Caught · Record next step'):bug.name+' · '+regions[bug.region]):''
    const returnFocus=!needsReview()&&document.activeElement===mail
    mail.hidden=!needsReview()
    if(returnFocus)document.getElementById('stage').focus({preventScroll:true})
    dock.dataset.workState=work?.state??''
    dock.dataset.focus=f?.state??''
    if(f)dock.dataset.species=f.species
    else delete dock.dataset.species
    status.hidden=!label
    if(status.textContent!==label)status.textContent=label
    goal.hidden=!destination
    if(goal.textContent!==destination)goal.textContent=destination
    dock.title=[name+' (G)',label,destination].filter(Boolean).join('\n')
    updatePanel()
    if(before!==target())targetChanged()
  })

  function request(op,note){
    if(op==='sessions')post('workbench',{action:op})
    else if(op==='focus'&&work?.board)post('workbench',{action:op})
    else if(op==='task'&&work?.board)post('workbench',{action:op,text:note.trim()||nextHunt(record,regions)})
  }
  return {panel,updatePanel,request,target,needsReview}
}
