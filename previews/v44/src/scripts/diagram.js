function rStudy(dimensional=false){
  const solid=!!dimensional, id='rs'+Math.random().toString(36).slice(2,10)+'-'
  const paint=k=>`url(#${id}${k})`, metal=solid?paint('metal'):'#f7ecdb', ink=solid?'#572d2a':'#53382a',bright=solid?'#ffe8d3':'#8e674a', shadow=solid?'#94473c':'#af8764',smoke=solid?'#2b1f23':'#fff9ef'
  const use=(k,attr='')=>`<use href="#${id}${k}" xlink:href="#${id}${k}" ${attr}/>`
  const path=(d,fill,stroke='none',sw=1)=>`<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
  const stroke=(d,col,w)=>path(d,'none',col,w)
  const jewel=(x,y,r=2.4)=>use('stone',`transform="translate(${x} ${y}) scale(${r})"`)
  const row=(x1,y1,x2,y2,n,r)=>Array.from({length:n},(_,k)=>jewel(x1+(x2-x1)*k/(n-1),y1+(y2-y1)*k/(n-1),r)).join('')
  const grad=(key,colors,attr='x2="1" y2=".4"')=>`<linearGradient id="${id}${key}" ${attr}>${colors.map((color,i)=>`<stop stop-color="${color}" offset="${i/(colors.length-1)}"/>`).join('')}</linearGradient>`
  const letter='M74 104 Q82 77 105 73 L112 64 Q129 70 150 67 C201 62 226 78 236 104 L244 114 Q239 125 239 135 Q237 162 207 179 L231 220 Q239 235 255 221 Q250 248 229 254 L216 266 Q197 262 187 240 L162 190 L144 191 L144 222 Q144 244 162 243 Q154 257 135 257 L116 267 Q99 257 85 257 L71 249 Q92 245 93 223 L93 179 L86 165 L93 154 L93 111 Q90 98 74 104 Z M144 109 L144 153 Q184 156 184 130 Q184 106 144 109 Z'
  const loop='M151 54 C142 36 157 25 172 25 C192 24 203 43 192 55 L182 68 L161 68 Z M160 44 A12 10 0 1 0 184 44 A12 10 0 1 0 160 44 Z'
  const branch='M103 217 C74 215 66 191 78 172 C99 139 132 162 152 142 C168 125 151 103 138 117 M100 217 C116 197 173 249 209 215 C229 195 214 168 198 174 C183 180 193 193 201 186'
  const letters=['M-10 -10H2Q10 -10 10 -5Q10 0 4 1L11 10H3L-3 1V11H-10Z M-3 -6V-2H1Q5 -2 4 -4Q4 -6 1 -6Z','M-9 -10H10V-4L7 -6H-3V-2H4V2H-3V6H7L10 4V11H-9Z','M-12 10L-3 -10H4L12 10H5L4 6H-4L-5 10Z M-2 2H2L0 -4Z','M9 -8L7 -3C0 -10 -6 -4 -4 3Q-3 7 4 5V2H0V-1H10V11Q-9 15 -11 1Q-12 -14 9 -8Z','M9 -9L7 -4Q0 -8 -3 -5Q-4 -3 3 -2Q12 0 9 6C7 12 -5 12 -10 9L-8 4Q0 8 3 5Q5 3 -3 2Q-11 0 -9 -6Q-7 -13 9 -9Z']
  const motif=(x,y,scale=1,angle=0)=>use('leaf',`transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})"`)
  const bloom=(x,y,size)=>use('bloom',`transform="translate(${x} ${y}) scale(${size})"`)

  const rails=letters.map((d,i)=>`<g transform="translate(267 ${102+i*30})">${path(d,'inherit','inherit',1.2)}</g>`).join('')
  const outlines=`<g fill-rule="evenodd"><path d="${letter} ${loop}"/>${rails}<path d="M253 93L253 229" fill="none" stroke="inherit" stroke-width="4"/></g>`
  const back=Array.from({length:19},(_,i)=>use('outline',`data-relief="${i-19}" fill="${paint('side')}" stroke="${i===0||i===3||i===12?'#edb89d':paint('side')}" stroke-width="${i?1.5:2}"`)).join('')
  const front=`<g data-relief="0" fill-rule="evenodd">
    ${path(loop,metal,ink,1)}${row(162,62,182,62,5,1.85)}
    ${Array.from({length:13},(_,i)=>{const a=i*Math.PI/10-.34;return jewel(172-16*Math.cos(a),43-14*Math.sin(a),2.6)}).join('')}
    ${path(letter,metal,ink,1.5)}
    <g clip-path="${paint('inner')}">${path(letter,paint('pave'))}
    ${stroke(letter,ink,5)}${stroke(letter,metal,4)}${stroke(letter,bright,1.2)}
    ${stroke('M92 89 Q107 80 126 88 L126 226 Q126 245 142 245 M114 87 Q203 67 217 114 Q231 163 174 172 L211 239 Q218 252 234 242',ink,17)}
    ${stroke('M92 89 Q107 80 126 88 L126 226 Q126 245 142 245 M114 87 Q203 67 217 114 Q231 163 174 172 L211 239 Q218 252 234 242',metal,15.4)}
    ${row(126,96,126,229,12,5.25)}
    ${Array.from({length:12},(_,i)=>{let a=(-100+i*16)*Math.PI/180;return jewel(165+54*Math.cos(a),129+42*Math.sin(a),5.4)}).join('')}
    ${jewel(139,89,5)}${row(148,172,163,172,2,5)}${row(180,184,210,238,6,5.1)}
    </g>
    ${path('M253 88 L263 85 L266 236 L249 236 L251 221 Z',metal,ink,.8)}
    ${row(255,101,255,224,21,2.25)}
    <g fill="${metal}" stroke="${ink}">${rails}</g>
    ${letters.map((d,i)=>`<g transform="translate(267 ${102+i*30})">${path(d,paint('micro'),bright,.5)}</g>`).join('')}
  </g>`
  const lattice=`<g data-relief="4">
    ${stroke(branch,ink,6)}${stroke(branch,metal,4.8)}${stroke(branch,bright,1.2)}
    ${motif(79,180,.88,-58)}${motif(77,187,1,-110)}${motif(89,159,.8,-20)}
    ${motif(102,156,.95,-46)}${motif(145,147,.9,50)}${motif(164,226,.73,-15)}
    ${motif(176,229,.94,146)}${motif(203,221,.95,83)}${motif(213,206,.9,57)}
    ${motif(219,196,.8,12)}${motif(124,80,.8,-60)}
    ${bloom(90,160,.86)}${bloom(125,157,1.05)}${bloom(193,222,1.1)}${bloom(225,97,.78)}
    ${jewel(141,117,3.1)}${jewel(201,186,2.7)}
    </g>`
  const guides=`<g stroke="${solid?'#c8a998':'#947451'}" opacity="${solid?.19:.54}" stroke-width=".52" fill="none">
    <path stroke-dasharray="4 3" d="M172 12V298 M33 163H330 M58 67H300M48 266H296M72 45V291M280 72V290"/>
    <path d="M48 69V265M45 70l6 -6M45 269l6 -6M37 67H60M37 266H60M72 283H280M69 286l6 -6M277 286l6 -6M172 44H210M305 88V244M297 88H312M297 234H312"/>
    <circle cx="172" cy="44" r="21"/><circle cx="171" cy="164" r="111" stroke-dasharray="16 4 1 4"/>
  </g>`
  let svg=`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100%" height="100%" viewBox="0 0 360 310" data-jewel-study="${solid?'model':'drawing'}" role="img" aria-label="${solid?'Illustrative relief model':'Design study'} of a wrapped initial R with REAGS side lettering" stroke-linejoin="round" stroke-linecap="round">
  <defs>
  ${grad('metal',['#743a33','#e39e85','#ffd7c0','#ab5a46','#ffe4d2','#d59173','#8f483a'])}
  ${grad('side',['#633029','#da977b','#542322','#ae6d5d','#f0a67d','#4a2429','#bd796d','#52232a'],'x2=".1" y2="1"')}
  ${grad('diam',['#f3e4e4','#f7fafc','#a2a5b7','#fff7ef','#95969b'])}
  ${grad('paper',solid?['#161a20','#272229','#111419']:['#f6f0e4','#fffbf2','#f1e8d8'],'x2=".7" y2="1"')}
  <g id="${id}stone">
    <circle r=".98" fill="${solid?paint('diam'):smoke}" stroke="${ink}" stroke-width=".115"/>
    ${path('M0 -1 L.35 -.38 L1 0 L.41 .42 L0 1 L-.4 .43 L-1 0 L-.4 -.41Z',solid?'#fffdf9':'none',solid?'#fff':'#b69979',.075)}
    ${path('M-.4 -.4H.4L.48 .37L-.38 .42Z',solid?'#bfc3d2':'none',solid?'#fae6dc':bright,.06)}
    ${path('M0 -1 L.65 -.69L.4 -.4Z M-1 0L-.42 .41L-.67 .72Z M.42 .4L.98 0L.65 .72Z',solid?'#9797a6':'#dcc3a6')}
  </g>
  <pattern id="${id}pave" width="7" height="7" patternUnits="userSpaceOnUse">${jewel(3.5,3.5,3.1)}<circle cx=".3" cy=".4" r=".38" fill="${ink}"/></pattern>
  <pattern id="${id}micro" width="4.3" height="4.3" patternUnits="userSpaceOnUse">${jewel(2.2,2.2,1.92)}</pattern>
  <pattern id="${id}mesh" width="15" height="15" patternUnits="userSpaceOnUse"><path d="M0 15V0H15" fill="none" stroke="${solid?'#907977':'#98764d'}" opacity="${solid?.23:.14}" stroke-width=".42"/></pattern>
  <g id="${id}outline">${outlines}</g>
  <clipPath id="${id}inner"><path d="${letter}" clip-rule="evenodd"/></clipPath>
  <g id="${id}leaf">
   ${path('M0 0Q-11 -12 0 -24 Q10 -10 0 0Z',metal,ink,.9)}
   ${stroke('M0 0L0 -21',shadow,.5)}
   ${jewel(0,-6,1.75)}${jewel(-.3,-11,2.8)}${jewel(-.3,-16.6,1.9)}
  </g>
  <g id="${id}bloom">${Array.from({length:5},(_,i)=>`<g transform="rotate(${72*i}) scale(.7 .68)">${path('M0 0 Q-10 -12 0 -18 Q11 -12 0 0Z',metal,ink,1)}${jewel(.1,-10,3.5)}</g>`).join('')}${jewel(0,0,4.4)}</g>
  </defs>
  <rect x="-120" y="-120" width="600" height="550" fill="${paint('paper')}"/>
  <rect x="-120" y="-120" width="600" height="550" fill="${paint('mesh')}"/>
  ${guides}
  ${solid?'<ellipse cx="176" cy="282" rx="86" ry="5" fill="#090506" opacity=".43"/>':''}
  ${solid?back:''}${front}${lattice}
  </svg>`
  if(solid)svg=svg.replace(/data-relief="(-?\d+)"/g,(s,z)=>`${s} transform="${setStudyAngle(25,+z)}"`)
  return svg
}
function setStudyAngle(deg,depth){
 const a=Math.max(0,Math.min(55,Number(deg)||0))*Math.PI/180
 const c=Math.cos(a),s=Math.sin(a)
 const project=z=>`matrix(${c} ${-.113*s} 0 1 ${180-172*c+(z+6)*s} ${172*.113*s-z*.2})`
 if(typeof depth==='number')return project(depth)
 for(const layer of document.querySelectorAll('[data-jewel-study="model"] [data-relief]')){
   layer.setAttribute('transform',project(+layer.getAttribute('data-relief')))
 }
}
