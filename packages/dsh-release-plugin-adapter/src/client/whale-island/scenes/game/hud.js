import {icon,brand,net} from './icons.js'
import {agentLink} from './agent.js'
import {skillButton} from './work.js'
import {species,goal,outfits,unlocks,total,kinds,exportCollection} from './records.js'
import {ports,zone,buildings,clamp} from './terrain.js'
import {insectArt} from './insects.js'
import {portraits as look} from '../wardrobe.js'
import {english,on,post,t} from '../bridge.js'
const regions=ports.map(([name])=>name)
const $=s=>document.querySelector(s)
const btn=(id,label,content,cl='disc')=>`<button type="button" class="${cl}" data-act="${id}" aria-label="${label}" title="${label}">${content}</button>`
const cmd=(id,label,ic,cl)=>btn(id,label,icon(ic),cl)
const star=icon('star')
const num=x=>x.toLocaleString(english?'en':'zh-CN')
const two=n=>String(n).padStart(2,'0')
const timeLabel=t=>Math.floor(Math.ceil(t)/60)+':'+two(Math.ceil(t)%60)
function drawMap(world){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=600
  const g=canvas.getContext('2d')
  g.fillStyle='#58c8df';g.fillRect(0,0,600,600)
  g.drawImage(world.land.canvas,0,0,600,600)
  for(const [x,z,r] of world.trees){
    g.fillStyle=zone(x,z)===2?'#e399b1':'#5db364'
    g.beginPath();g.arc(300+x*5,300+z*5,6*r,0,7);g.fill()
  }
  for(const [x,z] of buildings){
    g.fillStyle='#cd6551';g.strokeStyle='#fff8d0';g.lineWidth=4
    g.beginPath();g.roundRect(289+x*5,289+z*5,22,22,4);g.fill();g.stroke()
  }
  return canvas
}
export function createHud(world,record,actions){
  const hud=$('#hud')
  let expanded=false
  on('viewport',message=>{
    expanded=message.expanded===true
    if(panelName==='settings')openPanel('settings')
  })
  hud.innerHTML=`
    <div class="left">
      <div id="brand"><div>${brand}</div><span>${t('鲸屿捉虫记','Whale Island')}<small>${t('DSH 社区版','DSH Community')}</small></span></div>
      <button data-act="missions" id="mission"></button>
      <button id="link-dock" data-act="agent" aria-keyshortcuts="G" aria-label="${t('大肥鱼联络站','Companion')}" title="${t('大肥鱼联络站','Companion')} (G)"></button>
    </div>
    <div class="right">
      <div id="funds"><span>${star}</span><b id="score"></b></div>
      ${cmd('book',t('昆虫图鉴 (B)','Field guide (B)'),'book')}${cmd('wear',t('更换服装 (C)','Wardrobe (C)'),'shirt')}
      ${cmd('settings',t('暂停与设置 (Esc)','Pause and settings (Esc)'),'pause')}
    </div>
    <button type="button" id="island-mail" data-act="letter" hidden aria-keyshortcuts="R"
      title="${t('查看待确认会话 (R)','Review pending conversations (R)')}" aria-label="${t('查看待确认会话','Review pending conversations')}">
      <span>${t('查看来信','Review')} <kbd>R</kbd></span>
    </button>
    <div id="reward"></div>
    <div id="toast" role="status"></div>
    <div id="lock"><div id="lock-label"></div><div class="pointer"></div></div>
    <button data-act="map" id="map" title="${t('鲸屿地图 (M)','Island map (M)')}" aria-label="${t('鲸屿地图','Island map')}">
      <canvas id="radar" width="320" height="320"></canvas>
      <div class="north">N</div><span>${icon('pin')}<b id="region"></b></span>
    </button>
    <div id="controls">
      <span><kbd>WASD</kbd> ${t('移动','Move')}</span><span><kbd>Shift</kbd> ${t('奔跑','Run')}</span>
      <span class="drag-help"><svg viewBox="0 0 18 24" width="17" height="21" stroke="currentColor" stroke-width="1.7" fill="none"><rect x="2" y="1.5" width="14" height="21" rx="7"/><path d="M9 2v7M2 10h14"/></svg> ${t('拖动视角','Look around')}</span>
      <span><kbd>M</kbd> ${t('地图','Map')}</span>
    </div>
    <div id="acts">
      ${btn('jump',t('跳跃 (Space)','Jump (Space)'),icon('jump')+'<small>'+t('空格','Space')+'</small>','disc jump')}
      ${btn('swing',t('挥网捉虫 (E)','Catch (E)'),net+'<small>E</small>','disc swing')}
    </div>
    <div id="pad"><div></div></div>`
  const overlay=$('#overlay'),panel=$('#panel')
  const map=drawMap(world),radar=$('#radar').getContext('2d')
  const thumb=$('#map'),reg=$('#region'),mission=$('#mission'),points=$('#score'),lock=$('#lock'),lockLabel=$('#lock-label')
  const swing=$('.swing'),toast=$('#toast'),reward=$('#reward'),letter=$('#island-mail')
  let prev='',panelName='',bookId=0,mapPaint=0,toastTimer,prizeTimer,nearest=-1
  function targetChanged(){
    markTarget()
    mapPaint=0
    if(panelName==='map')openPanel('map')
  }
  const link=agentLink(record,show,regions,targetChanged)
  on('explore',()=>{
    if(panelName)openPanel('')
    $('#stage').focus({preventScroll:true})
  })
  function markTarget(){
    if(nearest>=0&&link.target===nearest)lockLabel.dataset.focus=t('同行','Quest')
    else delete lockLabel.dataset.focus
  }
  function refresh(){
    link.refresh()
    const trial=actions.trial
    const [title,hint,current,target]=goal(record)
    const key=trial?timeLabel(trial.time)+trial.n:current+'-'+title
    if(key!==prev){
      prev=key
      mission.innerHTML=trial?`<strong>${icon('timer')} ${t('连捕挑战','Timed run')} <em>${timeLabel(trial.time)}</em></strong><span>${t('已捕捉 '+trial.n+' 只 · 纪录 '+record.best+' 只',trial.n+' caught · Best '+record.best)}</span>`:
      `<strong>${icon('flag')}${title}<em>${current} / ${target}</em></strong><span>${hint}</span><div class="meter"><i style="width:${current/target*100}%"></i></div>`
    }
    points.textContent=num(record.score)
  }
  function show(msg,delay=2000){
    clearTimeout(toastTimer)
    toast.textContent=msg;toast.classList.add('pop')
    toastTimer=setTimeout(()=>toast.classList.remove('pop'),delay)
  }
  function prize(i,score,isNew,combo){
    clearTimeout(prizeTimer)
    reward.innerHTML=`<div class="medal">${insectArt(i)}</div><div><strong>${isNew?t('新发现 · ','New · '):''}${species[i].name}</strong><span>+${score}${t(' 星砂',' stardust')} ${combo>1?' · '+combo+t(' 连捕',' streak'):''}</span></div>`
    if(link.target===i){
      const tag=document.createElement('small')
      tag.textContent=t('同行目标 · 按 G 记录下一步','Quest catch · G for next step')
      reward.lastElementChild.append(tag)
    }
    reward.classList.remove('pop');void reward.offsetWidth;reward.classList.add('pop')
    prizeTimer=setTimeout(()=>reward.classList.remove('pop'),1800)
    refresh()
  }
  function mapInk(g,w,player,yaw,bugs,full=false){
    g.save()
    g.scale(w/600,w/600)
    g.clearRect(0,0,600,600)
    const zoom=full?1:2.42
    const x=300+player.x*5,z=300+player.z*5
    g.fillStyle='#5bc6e2';g.fillRect(0,0,600,600)
    if(!full){g.translate(300,300);g.scale(zoom,zoom);g.translate(-x,-z)}
    g.drawImage(map,0,0)
    function dot(a,b,r,c){
      g.beginPath();g.arc(a,b,r/zoom,0,7)
      g.fillStyle=c;g.fill();g.strokeStyle='#273e53';g.lineWidth=(full?1.5:4)/zoom;g.stroke()
    }
    const target=link.target
    for(const b of bugs)if(b.active){
      const a=300+5*b.x,q=300+5*b.z
      if(b.id===target){
        g.beginPath();g.arc(a,q,(full?9:22)/zoom,0,7)
        g.strokeStyle='#193551';g.lineWidth=(full?5:13)/zoom;g.stroke()
        g.strokeStyle='#ffdf68';g.lineWidth=(full?3:8)/zoom;g.stroke()
      }
      dot(a,q,full?4.4:b.id===5?21:12,species[b.id].color)
    }
    g.translate(x,z);g.rotate(-yaw)
    const d=full?1:1.65
    g.scale(d,d)
    g.beginPath();g.moveTo(0,-16);g.lineTo(12,12);g.lineTo(0,7);g.lineTo(-12,12);g.closePath()
    g.lineWidth=5;g.lineJoin='round';g.strokeStyle='white';g.stroke();g.fillStyle='#144d99';g.fill()
    g.restore()
  }
  function update(t,player,yaw,bugs,aim){
    if(aim){
      lock.style.transform='translate('+Math.round(aim.x)+'px,'+Math.round(aim.y)+'px)'
      if(aim.id!==nearest){
        lockLabel.textContent=species[aim.id].name
        lock.hidden=false;nearest=aim.id;markTarget();swing.classList.add('ready')
      }
    }else{
      lock.hidden=true;nearest=-1;swing.classList.remove('ready')
    }
    if(t>=mapPaint){
      mapPaint=t+.12
      mapInk(radar,320,player,yaw,bugs)
      const region=regions[zone(player.x,player.z)]
      if(reg.textContent!==region)reg.textContent=region
      if(actions.trial)refresh()
    }
  }
  function header(name,ic,hint=''){
    return `<header><h2 id="panel-title">${icon(ic)}${name}</h2><span>${hint}</span>${cmd('close',t('关闭','Close'),'close','cross')}</header>`
  }
  function render(name){
    if(name==='agent')return header(t('大肥鱼联络站','Companion'),'game',t('DSH 社区版','DSH Community'))+link.panel()
    if(name==='book'){
      const b=species[bookId],have=record.counts[bookId]
      return header(t('昆虫图鉴','Field guide'),'book',kinds(record)+t(' / 6 种',' / 6 species'))+`
        <div class="grid">${species.map((item,i)=>btn('entry-'+i,item.name,`
          <div class="specimen ${record.counts[i]?'':'unknown'}">${insectArt(i)}</div>
          <b>${item.name}</b><small>${record.counts[i]?t('已捕 '+record.counts[i]+' 只',record.counts[i]+' caught'):t('尚未发现','Not found')}</small>`,
          'entry '+(i===bookId?'chosen':''))).join('')}</div>
        <div class="note"><b>${icon('pin')}${regions[b.region]} · ${b.habit}</b>
        <p>${have?b.story:t('捕捉后解锁这只小虫的 DSH 故事。','Catch this insect to unlock its story.')}</p></div>
        ${skillButton(bookId)}
        <footer><span>${t('累计捕捉 '+num(total(record))+' 只',num(total(record))+' caught')}</span>${btn('export',t('导出至 DSH','Export to DSH'),icon('download')+t('导出 DSH 图鉴','Export guide'),'primary')}</footer>`
    }
    if(name==='map'){
      const target=species[link.target]
      return header(t('鲸屿地图','Island map'),'map',t('选择地点快速前往','Select a destination'))+`
        <div id="atlas"><canvas id="chart" width="840" height="840"></canvas>
        ${ports.map(([label,x,z],i)=>`<button data-act="warp-${i}" ${i===target?.region?'data-focus="target"':''} style="left:${[42,72,73,25][i]}%;top:${[35,21,74,73][i]}%">${icon('pin')}${label}</button>`).join('')}</div>
        <footer><span>${target?t('金圈标出同行目标 · '+target.name,'Gold rings mark your quest · '+target.name):t('彩色圆点代表昆虫栖息地','Colored dots show insect habitats')}</span>${btn('book',t('查看图鉴','Field guide'),t('查看图鉴','Field guide'),'secondary')}</footer>`
    }
    if(name==='wear'){
      return header(t('大肥鱼的衣橱','Wardrobe'),'shirt',num(record.score)+t(' 星砂',' stardust'))+`
       <div class="grid outfits">${Object.entries(outfits).map(([key,name])=>{
         const locked=record.score<unlocks[key]
         return btn('look-'+key,name,
          `<img src="${look[key]}" alt=""><b>${name}</b><small>${locked?icon('lock')+unlocks[key]+t(' 星砂',' stardust'):record.outfit===key?t('穿戴中','Wearing'):t('换上这套','Wear')}</small>`,'entry '+(locked?'locked':record.outfit===key?'chosen':''))
       }).join('')}</div>
       <footer><span>${t('捕虫积攒星砂，自动解锁新装','Earn stardust to unlock outfits')}</span>${btn('close',t('回到小岛','Return'),t('回到小岛','Return'),'primary')}</footer>`
    }
    if(name==='missions'||name==='results'){
      const [a,b,c,d]=goal(record)
      const result=name==='results',trial=actions.trial
      return header(result?t('挑战结束','Run complete'):t('海岛委托','Missions'),'flag')+`
        ${result?`<div class="result">${star}<strong>${t('捕捉了 '+actions.result.n+' 只',actions.result.n+' caught')}</strong><p>${actions.result.best?t('打破了自己的纪录！','New personal best!'):t('个人最佳 '+record.best+' 只','Best '+record.best)}</p></div>`:''}
        <div class="task"><h3>${a}<span>${c} / ${d}</span></h3><p>${b}${t('。集齐五种后，星光蝶会出现在风车门前。','. Collect five species to find the Starlight Butterfly by the windmill.')}</p>
        ${btn('book',t('查看图鉴','Field guide'),icon('book')+t('查看图鉴','Field guide'),'secondary')}</div>
        <div class="task gold"><h3>${t('90 秒连捕挑战','90-second run')}<span>${t('最佳 '+record.best+' 只','Best '+record.best)}</span></h3><p>${t('在 90 秒内捕捉尽可能多的昆虫。6 秒内连续捕捉可获得额外星砂，最高 3 倍。自由探索时也有连捕奖励。','Catch as many insects as you can in 90 seconds. Catch again within 6 seconds for up to 3× stardust. The bonus also applies in free exploration.')}</p>
        ${trial?btn('end',t('结束本轮','End run'),t('结束本轮','End run'),'secondary'):btn('start',t('开始挑战','Start run'),icon('timer')+(result?t('再来一次','Try again'):t('开始挑战','Start run')),'primary')}</div>
        <footer><span>${t('最长连捕 '+record.combo+' 只','Best streak '+record.combo)}</span>${btn('close',t('继续探索','Explore'),trial?t('继续挑战','Resume run'):t('继续探索','Explore'),'secondary')}</footer>`
    }
    if(name==='settings')return header(t('已暂停','Paused'),'pause',t('DSH 社区版','DSH Community'))+`
      <div class="shortcuts">${btn('map',t('鲸屿地图','Island map'),icon('map')+t('鲸屿地图','Island map'),'secondary')}${btn('missions',t('海岛委托','Missions'),icon('flag')+t('海岛委托','Missions'),'secondary')}${btn('wear',t('衣橱','Wardrobe'),icon('shirt')+t('衣橱','Wardrobe'),'secondary')}</div>
      <div class="prefs">
        ${btn('eco',t('切换帧率','Change frame rate'),icon('leaf')+t('画面模式','Graphics')+' <span>'+(record.eco?t('节能 · 30 帧','Eco · 30 fps'):t('流畅 · 60 帧','Smooth · 60 fps'))+'</span>','row')}
        ${btn('hour',t('切换时光 (L)','Change time (L)'),icon('sun')+t('岛上时光','Time of day')+' <span>'+[t('晴昼','Day'),t('晚霞','Sunset'),t('星夜','Night')][record.hour]+'</span>','row')}
        ${btn('audio',t('切换声音','Toggle sound'),icon(record.sound?'audio':'muted')+t('音乐与音效','Music and sound')+' <span>'+(record.sound?t('开','On'):t('关','Off'))+'</span>','row')}
        ${btn('photo',t('拍照 (H)','Take photo (H)'),icon('download')+t('海岛留影 <span>保存无界面照片</span>','Take a photo <span>Hide controls</span>'),'row')}
        ${document.fullscreenEnabled?btn('screen',t('切换全屏','Toggle full screen'),icon('expand')+t('全屏显示','Full screen')+' <span>'+(document.fullscreenElement?t('退出','Exit'):t('进入','Enter'))+'</span>','row'):btn('expand',t('切换工作区视图','Toggle workspace view'),icon('expand')+t('工作区视图','Workspace view')+' <span>'+(expanded?t('还原','Restore'):t('展开','Expand'))+'</span>','row')}
      </div>
      <div class="note"><b>${icon('game')}${t('操作方法','Controls')}</b>
      <p>${t('WASD 或方向键移动，Shift 奔跑，空格跳跃。靠近出现名字的小虫，按 E 或轻点画面挥网。拖动转向，滚轮缩放，按 Q 复位视角。触屏用左侧摇杆移动。','Move with WASD, the arrow keys or the left joystick. Hold Shift to run. Press Space to jump. When a name appears, press E or tap the scene to swing. Drag to turn, scroll to zoom and press Q to reset.')}</p><p>${t('B 图鉴　G 联络站　M 地图　R 查看来信　C 衣橱　Esc 暂停或返回','B Guide · G Companion · M Map · R Review mail · C Wardrobe · Esc Pause or return')}</p></div>
      <footer>${btn('back',t('退出鲸屿','Leave island'),t('退出鲸屿','Leave island'),'secondary')}${btn('close',t('继续游戏','Resume'),t('继续游戏','Resume'),'primary')}</footer>`
  }
  let opener
  function openPanel(name){
    toast.classList.remove('pop')
    const samePanel=!!name&&panelName===name
    const restore=samePanel?document.activeElement?.dataset.act:null
    const scroll=samePanel?panel.scrollTop:0
    if(name&&!panelName){
      opener=document.activeElement?.closest('button:focus-visible')||$('#stage')
      actions.pause(true)
    }
    if(panelName==='agent'&&name!=='agent')link.observe(false)
    panelName=name
    overlay.hidden=!name
    hud.classList.toggle('dim',!!name)
    hud.inert=$('#stage').inert=!!name
    if(!name){
      actions.pause(false)
      panel.replaceChildren()
      opener?.focus({preventScroll:true})
      return
    }
    panel.innerHTML=render(name)
    panel.className=name
    for(const item of panel.querySelectorAll('.entry')){
      item.setAttribute('aria-pressed',String(item.classList.contains('chosen')))
      const detail=item.querySelector('small')
      detail.id=item.dataset.act+'-detail'
      item.setAttribute('aria-describedby',detail.id)
    }
    if(name==='settings'){
      for(const button of panel.querySelectorAll('.row')){
        const value=button.querySelector('span')
        value.id='setting-'+button.dataset.act
        button.setAttribute('aria-describedby',value.id)
      }
    }
    if(name==='agent')link.observe(true)
    if(name==='map')mapInk($('#chart').getContext('2d'),840,actions.player,actions.yaw,actions.bugs,true)
    panel.scrollTop=scroll
    const target=restore&&[...panel.querySelectorAll('button')].find(button=>button.dataset.act===restore)
    const focus=target||panel
    focus.focus({preventScroll:true})
  }
  panel.addEventListener('keydown',event=>{
    if(event.key!=='Tab')return
    const controls=panel.querySelectorAll('button:not([disabled]),textarea')
    const first=controls[0],last=controls[controls.length-1]
    if(event.shiftKey&&(event.target===first||event.target===panel)){
      event.preventDefault()
      last?.focus()
    }else if(!event.shiftKey&&event.target===last){
      event.preventDefault()
      first?.focus()
    }
  })
  function review(){
    if(!panelName&&!letter.hidden)post('workbench',{action:'sessions'})
  }
  async function act(id){
    const [kind,arg]=id.split('-')
    if(kind==='swing'||kind==='jump'){if(!panelName)actions[kind]();return}
    if(kind==='letter'){review();return}
    if(kind==='back'){post('back');return}
    if(kind==='close'){openPanel('');return}
    if(kind==='entry'){bookId=+arg;openPanel('book');return}
    if(kind==='skill'&&panelName==='book'){
      post('workbench',{action:'skill',species:bookId})
      return
    }
    if(kind==='look'){
      if(panel.querySelector('[aria-busy=true]'))return
      if(record.score<unlocks[arg]){show(t('再收集 '+(unlocks[arg]-record.score)+' 星砂即可解锁','Earn '+(unlocks[arg]-record.score)+' more stardust to unlock'));return}
      if(record.outfit!==arg){
        const button=panel.querySelector('[data-act="'+id+'"]')
        button.setAttribute('aria-busy','true')
        const caption=button.querySelector('small')
        const previous=caption.textContent
        caption.textContent=t('正在换装','Changing')
        const changed=await actions.wear(arg)
        button.removeAttribute('aria-busy')
        caption.textContent=previous
        if(changed){
          link.refresh()
          if(panelName==='wear')openPanel('wear')
        }
      }
      return
    }
    if(kind==='export'){exportCollection(record);return}
    if(kind==='warp'){actions.warp(+arg);mapPaint=0;openPanel('');show(ports[+arg][0]);return}
    if(kind==='start'){actions.start();refresh();openPanel('');show(t('连捕挑战开始 · 90 秒','Timed run · 90 seconds'));return}
    if(kind==='end'){actions.end();refresh();return}
    if(kind==='photo'){await actions.setting(kind);return}
    if(kind==='expand'){post('expand');return}
    if(kind==='audio'||kind==='eco'||kind==='screen'||kind==='hour'){
      await actions.setting(kind)
      if(panelName==='settings')openPanel('settings')
      return
    }
    openPanel(kind)
  }
  document.addEventListener('click',e=>{
    const b=e.target.closest('[data-act]')
    if(b){void act(b.dataset.act)}
    else if(e.target===overlay)openPanel('')
  })
  refresh()
  return {refresh,prize,show,update,openPanel,review,get waiting(){return !letter.hidden},
    get panel(){return panelName},get target(){return link.target},pad:$('#pad'),thumb}
}
