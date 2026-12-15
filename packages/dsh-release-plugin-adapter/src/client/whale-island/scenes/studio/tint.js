import {Color} from 'three'
import {download} from '../bridge.js'

// Re-colour each garment channel relative to its original median brightness.
// Always start from the untouched vertex data, preserving seams and shadows.
export function palette(body,saved,redraw) {
  const attr=body.geometry.attributes.color
  const raw=attr.array.slice()
  const channels={}
  for(const [key,ranges] of Object.entries(body.userData.tint||{})){
    const offsets=[],light=[],samples=[]
    for(const [start,count] of ranges)for(let i=start;i<start+count;i++){
      const k=i*4
      const l=.2126*raw[k]+.7152*raw[k+1]+.0722*raw[k+2]
      offsets.push(k)
      light.push(l)
      samples.push([l,k])
    }
    if(!samples.length)continue
    samples.sort((a,b)=>a[0]-b[0])
    const [med,k]=samples[samples.length>>1]
    channels[key]={offsets,light,median:Math.max(2,med),
      original:'#'+new Color(raw[k]/255,raw[k+1]/255,raw[k+2]/255).getHexString()}
  }
  function update(){
    attr.array.set(raw)
    for(const [key,hex] of Object.entries(saved)){
      const group=channels[key]
      if(!group)continue
      const color=new Color(hex).toArray()
      group.offsets.forEach((o,i)=>{
        const lum=group.light[i]/group.median
        const gain=Math.pow(lum,.86)
        for(let c=0;c<3;c++){
          const base=color[c]
          const value=gain<=1?gain*base:(base+Math.min(1-base,Math.pow(gain-1,.84)*(.035+base*.65)))
          attr.array[o+c]=Math.round(255*Math.min(1,Math.max(0,value)))
        }
      })
    }
    attr.needsUpdate=true
    redraw()
  }
  update()
  return {
    channels,
    get:key=>saved[key]||channels[key]?.original||'#ffffff',
    set:changes=>{Object.assign(saved,changes);update()},
    reset(){for(const key of Object.keys(saved))delete saved[key];update()}
  }
}
export function exportModel(bytes,body){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const size=view.getUint32(12,true)
  const data=JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+size)))
  const acc=data.accessors[data.meshes[0].primitives[0].attributes.COLOR_0]
  const chunk=data.bufferViews[acc.bufferView]
  const attr=body.geometry.attributes.color
  if(acc.componentType!==5121||acc.type!=='VEC4'||(chunk.byteStride||4)!==4||acc.count!==attr.count)throw Error('Unexpected vertex layout')
  bytes.set(attr.array,28+size+(chunk.byteOffset||0)+(acc.byteOffset||0))
  download('model',bytes.buffer)
}
