import whale from '../assets/whale.svg'
const paths={
  book:'<path d="M3 4q5-1 9 2 4-3 9-2v15q-4-1-9 2-4-3-9-2zM12 6v15M6 8l3 .7M6 12l3 .7M15 9l3-.8M15 13l3-.8"/>',
  shirt:'<path d="m8 3-6 4 2.7 5L7 11v10h10V11l2.3 1L22 7l-6-4a4 4 0 0 1-8 0Z"/>',
  menu:'<path d="M5 6h14M5 12h14M5 18h10"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  back:'<path d="m14 5-7 7 7 7"/>',
  star:'<path d="m12 2 3 6.5 7 .8-5.2 5 1.3 7L12 18l-6.2 3.3 1.3-7L2 9.3l7-.8Z" fill="currentColor" stroke="none"/>',
  flag:'<path d="M5 21V4m0 1c5-5 9 4 15-1l-2.7 5L20 14c-6 4-9-5-15-1" fill="currentColor"/>',
  map:'<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15"/>',
  pin:'<path d="M5 10a7 7 0 0 1 14 0c0 4-7 12-7 12S5 14 5 10Z"/><circle cx="12" cy="10" r="2.2"/>',
  timer:'<path d="M10 2h4m-2 0v3m6 2 2-2m-8 4v4l3 2"/><circle cx="12" cy="13.5" r="8.5"/>',
  jump:'<path d="M12 16V3M6 9l6-6 6 6M4 17q8 7 16 0M7 15l-3-1M17 15l3-1" stroke-width="2.5"/>',
  audio:'<path d="M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q7 7 0 14"/>',
  muted:'<path d="M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6"/>',
  expand:'<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
  leaf:'<path d="M20 3Q1 3 5 17c11 5 15-4 15-14ZM3 21 14 10"/>',
  check:'<path d="m5 12 4 4 10-10"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  game:'<path d="M8 7h8q4 0 5 5l1 5q-1 5-6 0H8q-5 5-6 0l1-5q1-5 5-5ZM6 12h4M8 10v4M15 12h.2m2.5-2h.2"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  pause:'<path d="M8 6v12M16 6v12" stroke-width="4"/>',
  sun:'<circle cx="12" cy="12" r="4" fill="currentColor"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>'
}
export function icon(name){
  return '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths[name]+'</svg>'
}
export const brand=whale.replace('fill="#000"','fill="currentColor"')
export const net=`<svg viewBox="0 0 72 72" fill="none" stroke="#253951" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
 <path d="M35 13Q14 18 20 43Q42 49 54 30" fill="#fffcde"/>
 <path d="M23 28 38 43M20 38l6 6m4-22 15 18M21 37 36 19M24 44l18-20m-6 18 11-15" stroke="#b09463" stroke-width="1.7"/>
 <path d="m37 36-26 24q-2 6 5 6l26-27" fill="#e38b4c"/>
 <path d="m33 38 6 6-4 4-6-6z" fill="#6ee1d1"/>
 <ellipse cx="46" cy="24" rx="13" ry="20" transform="rotate(-44 46 24)" fill="#fff7d5" stroke-width="3.4"/>
 <path d="m33 21 15 16M38 13l19 18M47 12l9 9M38 27l10-12M45 33l10-10" stroke="#d4ac59" stroke-width="1.6"/>
 <ellipse cx="46" cy="24" rx="13" ry="20" transform="rotate(-44 46 24)" stroke="#f67543" stroke-width="2.2"/>
 </svg>`
