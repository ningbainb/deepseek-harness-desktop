import {download,english,post,record,t} from '../bridge.js'
import {newRecord,parseRecord,UNLOCKS} from '../../../../core/island.ts'

export const outfits=english
  ? {maid:'Classic Maid',raincoat:'Lemon Raincoat',hanfu:'Peach Blossom',sailor:'Tide Sailor',winter:'Snow Cape',pajamas:'Whale Pajamas',witch:'Moonlit Witch'}
  : {maid:'经典女仆',raincoat:'柠檬雨衣',hanfu:'桃花春衫',sailor:'潮汐水手',winter:'初雪斗篷',pajamas:'鲸鲸睡衣',witch:'月夜魔法师'}
export const unlocks=UNLOCKS
export const species=[
  {name:'记忆蝶',color:'#29daff',region:0,score:10,habit:'爱在风车前的花丛里打转。',story:'两次对话里的记忆对不上？顺着蓝色的翅粉，找回走丢的上下文。'},
  {name:'队列蜂',color:'#ffc23a',region:0,score:15,habit:'沿着花田小路，一朵接一朵采蜜。',story:'任务看板迟迟排不到下一项，原来队列蜂把花粉塞进了等待队列。'},
  {name:'断点瓢虫',color:'#ff6351',region:3,score:20,habit:'藏在集市橙黄色的树荫里。',story:'插件下载断在半路。瓢虫背上每一颗圆点，都替社区记住了续传位置。'},
  {name:'幻影蛾',color:'#c295ff',region:2,score:30,habit:'在天文台的紫色花海里盘旋。',story:'换过皮肤后，旧背景偶尔会闪一下。抖落翅膀上的残影，恢复原来的配色。'},
  {name:'回环蜻蜓',color:'#23dba9',region:1,score:25,habit:'追着灯塔的光，在岸边绕圈。',story:'连接恢复了，重试还在一遍遍继续。跟着它飞过一圈，给循环补上出口。'},
  {name:'星光蝶',color:'#ffe35c',region:0,score:80,habit:'收齐前五种后，在风车门前现身。',story:'五条线索合在了一起。大肥鱼把最后一条修复记录，写进了鲸屿的星光里。'}
]
if (english) {
  const entries=[
    ['Memory Butterfly','Circles the flower beds in front of the windmill.','A trail of blue wing dust leads back to a missing bit of conversation.'],
    ['Queue Bee','Follows the path from flower to flower.','A job was stuck in the queue. The bee had left pollen between the tasks.'],
    ['Breakpoint Ladybug','Hides among the orange trees in the market.','Each spot remembers where to resume an interrupted plugin download.'],
    ['Phantom Moth','Flies over the purple flowers at the observatory.','A flicker of the old theme clings to its wings. A quick flutter restores the new colors.'],
    ['Loop Dragonfly','Follows the lighthouse beam along the shore.','The connection came back, but retries continued. Follow the dragonfly to find a way out of the loop.'],
    ['Starlight Butterfly','Collect the other five species, then visit the windmill.','The clues fit together. The final fix is written in the starlight over Whale Island.']
  ]
  entries.forEach(([name,habit,story],i)=>Object.assign(species[i],{name,habit,story}))
}

export function readRecord(){
  return parseRecord(record)??newRecord()
}
export function saveRecord(record){
  post('save',{record})
}
export const goldOpen=s=>s.counts.slice(0,5).every(n=>n>0)
export const kinds=s=>s.counts.filter(n=>n>0).length
export const total=s=>s.counts.reduce((a,b)=>a+b,0)
export function goal(s){
  if(total(s)<3)return [t('初次出发','First steps'),t('捕捉任意 3 只昆虫','Catch any 3 insects'),total(s),3]
  if(!goldOpen(s))return [t('寻访鲸屿','Island tour'),t('收集 5 种不同的昆虫','Find 5 different species'),kinds(s),5]
  if(!s.counts[5])return [t('星光来信','Starlight'),t('去风车门前寻找星光蝶','Find the butterfly by the windmill'),5,6]
  return [t('图鉴已集齐','All species found'),t('探索小岛，挑战连捕','Explore or start a timed run'),6,6]
}
// DSH 私人小应用的清单交换格式。只传递本地游戏收藏，不包含账号或设备信息。
export function exportCollection(s){
  const data={format:'dshapp',version:1,definition:{kind:'checklist',title:t('鲸屿捉虫记 · 大肥鱼图鉴','Whale Island · Field guide'),description:english?'Whale Island · '+kinds(s)+'/6 species · '+total(s)+' catches · '+s.score+' stardust':'DSH 社区版 · 已发现 '+kinds(s)+' / 6 种，累计捕捉 '+total(s)+' 只，获得 '+s.score+' 星砂。'},
    entries:[{key:'private-app-state',value:{entries:species.map((b,i)=>({id:'bug-'+i,text:b.name+' · '+s.counts[i]+t(' 只  ',' caught · ')+b.habit,stage:s.counts[i]?1:0}))}}]}
  download('collection',new TextEncoder().encode(JSON.stringify(data,null,2)).buffer)
}
