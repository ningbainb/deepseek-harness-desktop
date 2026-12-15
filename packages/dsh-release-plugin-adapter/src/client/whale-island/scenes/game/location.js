import {parseIslandLocation} from '../../../../core/island.ts'
import {on,post,returnLocation} from '../bridge.js'
import {ground} from './terrain.js'

// Shoreline and camera limits are shared with the host. Generated scenery is
// only known in this scene, so repeat the collision check before spawning.
export function arrivalPoint(world){
  const point=parseIslandLocation(returnLocation)
  if(!point)return null
  const {x,z}=point
  if(!(ground(x,z)>=0)||!world.clear(x,z,.36-1e-6))return null
  return point
}

const angle=value=>Math.abs(value)<=Math.PI?value:Math.atan2(Math.sin(value),Math.cos(value))

export function rememberView(player,view){
  on('remember',()=>{
    const {x,z,facing}=player
    const {yaw,tilt,zoom}=view()
    post('location',{value:{x,z,yaw:angle(yaw),tilt,zoom,facing:angle(facing)}})
  })
}
