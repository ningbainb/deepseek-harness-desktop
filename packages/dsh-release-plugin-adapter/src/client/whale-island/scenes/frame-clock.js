// Keep presentation deadlines separate from elapsed simulation time. Rounding
// every period up to a whole display refresh loses frames on e.g. 75 Hz panels.
export function frameClock(){
  let last, rate, deadline

  // Supply a rate only if that frame was already drawn synchronously.
  function reset(now,fps){
    last=now
    rate=fps
    deadline=fps?now+1000/fps:undefined
  }

  function step(now,fps){
    const interval=1000/fps
    if(rate!==fps){
      deadline=rate?last+interval:now
      rate=fps
    }
    if(now+.5<deadline)return null
    const elapsed=last===undefined?0:Math.max(0,now-last)
    last=now
    // Retain fractional refreshes, but never queue a burst after a stall.
    deadline=(now-deadline>=interval?now:deadline)+interval
    return elapsed*.001
  }

  return {reset,step,get deadline(){return deadline}}
}
