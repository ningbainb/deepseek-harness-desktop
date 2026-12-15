import {portraits} from '../wardrobe.js'
import {t} from '../bridge.js'
const $=s=>document.querySelector(s)
const svg=(paths,box='0 0 24 24')=>'<svg viewBox="'+box+'" aria-hidden="true">'+paths+'</svg>'
const icon = name=>svg('<path d="'+icons[name]+'"/>')
const icons={
  camera:'M3 6.5h4L9 4h6l2 2.5h4a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7.5a1 1 0 0 1 1-1Z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
  save:'M12 3v12m-4-4 4 4 4-4 M4 15v4q0 2 2 2h12q2 0 2-2v-4',
  light:'M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0 M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  outline:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
  bones:'M15 5a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0M4 19a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0M15 5 8.5 7.5 6.5 16.5M9 19l6.5-2.5 2-9M8.5 7.5l7 9',
  wire:'M12 2 21 7v10l-9 5-9-5V7Z M3 7l9 5 9-5 M12 12v10 M12 2v10 M3 17l9-5 9 5',
  reset:'M3 10a9 9 0 1 1 1 7 M3 4v6h6',
  play:'M7 3.5 21 12 7 20.5Z',
  pause:'M6 4h4v16H6Z M14 4h4v16h-4Z',
  shirt:'M8 3 2 6l2 6 3-1v10h10V11l3 1 2-6-6-3q-4 6-8 0Z',
  mood:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M8.5 10v1m7-1v1 M9 15q3 3 6 0',
  motion:'M16 4a1.75 1.75 0 1 1-3.5 0A1.75 1.75 0 1 1 16 4ZM4 10l4-3 5 2 3 4 5-1 M12.5 9 9 14l5 3v5 M9 14l-2 5H2',
  palette:'M12 2a10 10 0 1 0 0 20q2 0 1-2.5c-1-3 1-4.5 4-4.5h2c2 0 3-2 3-4 0-5-4-9-10-9Z M7 12a.8.8 0 1 1-1.6 0 .8.8 0 1 1 1.6 0M10 7.5a.8.8 0 1 1-1.6 0 .8.8 0 1 1 1.6 0M15 6.5a.8.8 0 1 1-1.6 0 .8.8 0 1 1 1.6 0M19 10a.8.8 0 1 1-1.6 0 .8.8 0 1 1 1.6 0',
}
const outfits={
  maid:[t('女仆装','Maid'),t('经典女仆装','Classic Maid'),'#354580'],sailor:[t('水手服','Sailor'),t('潮汐水手','Tide Sailor'),'#809ad7'],
  hanfu:[t('汉服','Hanfu'),t('桃花春衫','Peach Blossom'),'#ecadba'],raincoat:[t('雨衣','Raincoat'),t('柠檬雨衣','Lemon Raincoat'),'#fad95b'],
  witch:[t('魔法裙','Witch'),t('月夜魔法师','Moonlit Witch'),'#7053a8'],winter:[t('斗篷','Cape'),t('初雪斗篷','Snow Cape'),'#c45b6e'],pajamas:[t('睡衣','Pajamas'),t('鲸鲸睡衣','Whale Pajamas'),'#89c8d4']
}
const clips={Idle:t('待机','Idle'),Wave:t('挥手','Wave'),Walk:t('走路','Walk'),Run:t('奔跑','Run'),Jump:t('跳跃','Jump'),Bow:t('鞠躬','Bow'),Cheer:t('欢呼','Cheer'),Think:t('思考','Think'),Sleep:t('睡觉','Sleep'),Stretch:t('伸懒腰','Stretch'),Dance:t('跳舞','Dance')}
const expressions={
  auto:[t('自动','Auto'),'M6 8a10 10 0 0 1 18 1l.5 2m-5-1 5 1 1-5 M24 16a10 10 0 0 1-18-1l-.5-2m5 1-5-1-1 5'],
  neutral:[t('默认','Neutral'),'M4 9h7m8 0h7M7.5 10v4m15-4v4M14.6 17h.8'],
  Blink:[t('闭眼','Blink'),'M4 11q3 3 7 1m8 0q4 2 7-1M14.5 16h1'],
  Smile:[t('开心','Smile'),'M4 11q3-7 7 0m8 0q4-7 7 0M12 15q3 5 6 0'],
  Wink:[t('眨眼','Wink'),'M4 11q3-5 7 0 M19 8h7m-3 1v4 M12 15q3 4 6 0'],
  Surprise:[t('惊讶','Surprise'),'M6 10a2 3 0 1 0 4 0 2 3 0 1 0-4 0 M20 10a2 3 0 1 0 4 0 2 3 0 1 0-4 0 M13 17a2 2.5 0 1 0 4 0 2 2.5 0 1 0-4 0'],
  Sad:[t('难过','Sad'),'M5 10l6-3m8 0 6 3 M8 11v2m14-2v2 M12 18q3-4 6 0'],
  Angry:[t('生气','Angry'),'M4 7l7 3m8 0 7-3 M8 11v2m14-2v2 M12 18q3-4 6 0'],
  Sleepy:[t('困倦','Sleepy'),'M4 11l7 1m8 0 7-1M8 12v1m14-1v1M14 17h2 M23 2h4l-4 5h4'],
  Talk:[t('说话','Talk'),'M4 9h7m8 0h7M8 10v3m14-3v3M12 15h6q-3 8-6 0Z']
}
const presets=[
  [t('樱花','Cherry'),'#df91ac','#94516e','#fff7fb'],[t('海盐','Sea salt'),'#78c7cb','#31698a','#ebfffa'],
  [t('葡萄','Grape'),'#9378ce','#442878','#fbf4ff'],[t('蜂蜜','Honey'),'#ebb742','#74471f','#fff8dc'],
  [t('墨夜','Ink'),'#243351','#4d6f9f','#c6dafa']
]
const keys=['main','accent','trim']
const toggles=['light','outline','wire','bones']
function mark(el,on){
  const value=String(!!on)
  if(el.getAttribute('aria-pressed')!==value)el.setAttribute('aria-pressed',value)
}
function button(parent,kind,key,html,cb){
  const b=document.createElement('button')
  b.dataset[kind]=key;b.innerHTML=html;b.onclick=cb
  parent.appendChild(b)
  return b
}
export function mount(api){
  const s=api.state
  document.querySelectorAll('[data-icon]').forEach(node=>node.insertAdjacentHTML('afterbegin',icon(node.dataset.icon)))
  for(const key of api.styles){
    const [label,title]=outfits[key]
    const im='<img alt="" src="'+portraits[key]+'">'
    const b=button($('#looks'),'style',key,im+label,()=>api.style(key))
    b.title=title
  }
  const tint=button($('#looks'),'option','palette',icon('palette')+t('配色','Colors'),()=>{
    const panel=$('#tints')
    panel.hidden=!panel.hidden
    mark(tint,!panel.hidden)
    tint.setAttribute('aria-expanded',String(!panel.hidden))
    if(!panel.hidden)panel.scrollIntoView({block:'nearest'})
  })
  tint.id='tint';mark(tint,false)
  tint.setAttribute('aria-controls','tints')
  tint.setAttribute('aria-expanded','false')
  const keyPose={Idle:0,Wave:1.3,Walk:.24,Run:.19,Jump:.72,Bow:1.15,Cheer:.52,Think:1.9,Sleep:3.1,Stretch:1.62,Dance:1.38}
  for(const [key,name] of Object.entries(clips))button($('#motions'),'clip',key,name,()=>api.clip(key,s.playing?0:keyPose[key]))
  for(const [key,[name,d]] of Object.entries(expressions)){
    const face=svg('<path d="'+d+'"/>','0 0 30 24')
    button($('#faces'),'face',key,face+name,()=>{
      api.face(key)
      if(!$('#intensity').hidden)$('#intensity').scrollIntoView({block:'nearest'})
    })
  }
  for(const key of keys)$('#'+key).oninput=e=>api.tint().set({[key]:e.target.value})
  for(const [name,main,accent,trim] of presets){
    const im='<i style="background:linear-gradient(90deg,'+main+' 54%,'+accent+' 54% 80%,'+trim+' 80%)"></i>'
    button($('.presets'),'preset',name,im+name,()=>{
      api.tint().set({main,accent,trim});palette(api.tint())
    })
  }
  $('#original').onclick=()=>{api.tint().reset();palette(api.tint())}
  for(const id of toggles)$('#'+id).onclick=()=>api.toggle(id)
  $('#play').onclick=()=>api.play(!s.playing)
  $('#speed').onchange=e=>api.speed(+e.target.value)
  $('#strength').oninput=e=>api.strength(e.target.valueAsNumber/100)
  $('#snap').onclick=api.capture
  $('#save').onclick=api.save
  const angles=[...document.querySelectorAll('[data-angle]')]
  for(const b of angles)b.onclick=()=>api.angle(+b.dataset.angle)
  $('#reset').onclick=()=>api.angle(0)
  const time=$('#time'),elapsed=$('#elapsed'),play=$('#play')
  time.oninput=()=>{const pos=time.valueAsNumber;api.play(false);api.seek(pos)}
  document.addEventListener('keydown',e=>{
    if(!e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.isComposing&&e.code==='Space'&&!e.repeat&&['BODY','CANVAS'].includes(e.target.tagName)){
      e.preventDefault();api.play(!s.playing)
    }
  })
  function palette(colors){
    for(const key of keys){
      const input=$('#'+key)
      input.value=colors.get(key)
      input.disabled=!colors.channels[key]
      input.parentElement.hidden=input.disabled
    }
  }
  function sync(){
    for(const kind of ['style','clip','face']){
      for(const b of document.querySelectorAll('button[data-'+kind+']'))mark(b,b.dataset[kind]===s[kind])
    }
    for(const key of toggles)mark($('#'+key),s[key]&&!(s.wire&&key!=='wire'&&key!=='bones'))
    $('#outline').disabled=$('#light').disabled=s.wire
    $('#now').textContent=clips[s.clip]||s.clip
    $('#look').textContent=outfits[s.style][1]
    $('#motionInfo').textContent=clips[s.clip]+' · '+s.duration.toFixed(2)+t(' 秒',' s')
    $('#faceInfo').textContent=s.face==='auto'?t('跟随动作','Follow motion'):expressions[s.face][0]
    $('#intensity').hidden=s.face==='auto'||s.face==='neutral'
    $('#strength').value=Math.round(s.strength*100)
    $('#intensity output').textContent=Math.round(s.strength*100)+'%'
    play.innerHTML=icon(s.playing?'pause':'play')
    play.title=s.playing?t('暂停','Pause'):t('播放','Play')
    play.setAttribute('aria-label',play.title)
    time.max=s.duration
    for(const option of $('#speed').options)option.selected=+option.value===s.speed
  }
  let renderedAngle,readout=''
  function update(){
    time.value=s.time
    const value=s.time.toFixed(2)+' / '+s.duration.toFixed(2)+' s'
    if(readout!==value){elapsed.textContent=value;readout=value}
    const angle=Math.abs(s.pitch)<.2?(((s.yaw%360)+360)%360).toFixed(1):''
    if(renderedAngle!==angle){
      for(const b of angles)mark(b,angle!==''&&+b.dataset.angle===+angle)
      renderedAngle=angle
    }
  }
  return {sync,time:update,palette}
}
