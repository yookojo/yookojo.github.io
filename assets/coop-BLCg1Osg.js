const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/coop-city-UETk9zCg.js","assets/coop-city-jOIEvkgC.css"])))=>i.map(i=>d[i]);
import{_ as O}from"./index-C0YnBivN.js";const m="/media/work/coopplus/",p=[["p1.jpg","player 1, keyboard and mouse, on the main monitor at its full refresh rate."],["p2.jpg","the same moment from player 2’s camera. this view goes to the second screen, a tv here."],["onescreen.jpg","one monitor: the view splits side by side. top / bottom works too, and it switches by itself if a screen is unplugged."],["menu.jpg","the co-op menu, drawn in gta’s own menu style: screens, swap, which controller, button set-up, activities."],["render-before.jpg","renderer research: gta’s main scene pass, drawn from player 1’s camera."],["render-p2.jpg","the same pass cloned in memory and pointed at player 2’s camera. the first step towards both views in one frame."]],z="#3fd65a",P="#d63fc8";function B(t){t.innerHTML=`
<p class="m"><span class="cx-tag">real screenshots</span>my gta v mod, coopplus, running on my pc. the frame router under the pictures is a slowed-down simulation of what the mod does on every frame.</p>
<figure class="cx-gal">
  <div class="cx-main"><img alt="" decoding="async"></div>
  <figcaption class="m" aria-live="polite"></figcaption>
  <div class="cx-thumbs">${p.map(([e],s)=>`<button aria-label="screenshot ${s+1}"><img src="${m}${e}" alt="" loading="lazy"></button>`).join("")}</div>
</figure>
<div class="cx-links"><a class="btn red" href="https://github.com/yookojo/gta5-coop-plus/releases/latest" target="_blank" rel="noopener">download ↗</a><a class="btn" href="https://github.com/yookojo/gta5-coop-plus" target="_blank" rel="noopener">code on github ↗</a><span class="m">gta v legacy (directx 11), story mode, with script hook v.</span></div>

<h3 class="cx-h">how one game feeds two screens</h3>
<p class="m">gta only has one camera. the mod switches the camera between the two players on every frame, so the game draws player 1, player 2, player 1, player 2... each frame then has to reach the right screen.</p>
<div class="cx-router">
  <div class="cx-col"><span class="lab">1. gta draws</span><div class="cx-fr"><img alt=""><i></i><b class="who"></b></div><span class="cx-cap" data-k="src"></span></div>
  <div class="cx-col"><span class="lab">2. the last frames, newest first</span><div class="cx-belt"></div><span class="cx-cap" data-k="rule"></span></div>
  <div class="cx-col cx-outs">
    <div class="cx-scr" data-s="0"><span class="lab">monitor · player 1</span><div class="cx-fr"><img alt=""><b class="who"></b></div><span class="cx-st"></span></div>
    <div class="cx-scr" data-s="1"><span class="lab">tv · player 2</span><div class="cx-fr"><img alt=""><b class="who"></b></div><span class="cx-st"></span></div>
  </div>
</div>
<div class="cx-rctl" role="group" aria-label="routing method">
  <button class="chip" data-m="tag">read the tag (what ships)</button><button class="chip" data-m="count">count frames (my first try)</button>
  <button class="btn red" data-act="stutter">make the game stutter</button>
</div>
<p class="m cx-note" aria-live="polite"></p>

<h3 class="cx-h">player 2 is a real player</h3>
<div class="cx-two">
  <ul class="cx-list">
    <li>walks, sprints, crouches, jumps and climbs on their own controller</li>
    <li>aims and shoots with their own guns, ammo and weapon wheel</li>
    <li>gets into any car as driver or passenger, does drive-bys, flies helicopters</li>
    <li>has their own money, shop, wanted level and minimap, in gta’s own hud style</li>
  </ul>
  <ul class="cx-list">
    <li>revive each other, or play deathmatch, survival waves and races</li>
    <li>hides during cutscenes and follows you when a mission moves you</li>
    <li>any controller: xbox, playstation, switch or generic, with a button-remap wizard</li>
    <li>two screens, side by side, or top / bottom; an installer for epic, steam and rockstar</li>
  </ul>
</div>

<h3 class="cx-h">how it is built</h3>
<div class="cx-eng">
  <div class="lxpanel"><b>frame routing on the gpu</b><span>c++ add-on in direct3d 11's present call. a pixel shader reads each frame's tag and sends it to the game window or to a second window on the tv with its own swap chain, upscaled to the tv's resolution. nothing waits on the gpu.</span></div>
  <div class="lxpanel"><b>keeping the controllers apart</b><span>gta reads every xbox pad, so player 2 would move player 1 too. the mod patches xinput in memory so player 2's pad only reaches player 2. playstation and switch pads are read directly.</span></div>
  <div class="lxpanel"><b>hot reload into the running game</b><span>the gameplay is c# on script hook v .net. a small loader swaps in a rebuilt core in about a second, without restarting gta.</span></div>
  <div class="lxpanel"><b>tests that play the real game</b><span>a test runner sends commands into the live game, waits for log lines and takes screenshots. 12 scripted tests pass on the release build, and the builds are byte-for-byte reproducible.</span></div>
  <div class="lxpanel"><b>no admin prompt on epic</b><span>epic's start-up stub re-ran the rockstar launcher installer as administrator on every launch. the mod replaces it with a stub that starts the launcher directly.</span></div>
  <div class="lxpanel"><b>renderer research</b><span>found gta's viewport and render-pass lists in memory and cloned the main scene pass onto player 2's camera, the first step to drawing both views in one frame.</span></div>
</div>

<div class="cx-try">
  <h3 class="cx-h">try the split-screen idea in your browser</h3>
  <p class="m">a small top-down game i made to show the same idea: two players, two cameras, one world. it is not gta.</p>
  <button class="btn" data-act="city">open the browser version</button>
  <div class="cx-city"></div>
</div>`;const g=[];let i=null;const k=t.querySelector(".cx-main img"),A=t.querySelector(".cx-gal figcaption"),S=[...t.querySelectorAll(".cx-thumbs button")];let o=-1,v=!0;function h(e){o=(e+p.length)%p.length;const[s,n]=p[o];k.src=m+s,k.alt=n,A.textContent=`${o+1} / ${p.length} · ${n}`,S.forEach((d,r)=>{d.classList.toggle("on",r===o),d.setAttribute("aria-pressed",String(r===o))})}S.forEach((e,s)=>e.addEventListener("click",()=>{v=!1,h(s)})),t.querySelector(".cx-main").addEventListener("click",()=>{v=!1,h(o+1)}),h(0),g.push(setInterval(()=>{v&&x&&h(o+1)},4200));const y=[m+"p1-s.jpg",m+"p2-s.jpg"],q=[z,P],$=t.querySelector(".cx-router .cx-col:first-child img"),I=t.querySelector(".cx-router .cx-col:first-child i"),_=t.querySelector('[data-k="src"]'),T=t.querySelector('[data-k="rule"]'),M=t.querySelector(".cx-belt"),N=[...t.querySelectorAll(".cx-scr")],G=t.querySelector(".cx-note");let E="tag",c=1040,a=1,w=!1,L=0,u=[];const H={tag:"what ships: every frame carries a 6 x 6 pixel colour tag, green for player 1 and magenta for player 2, drawn last. the shader reads it on the gpu, sends the frame to the right screen and paints over it. a stutter can’t swap the screens.",count:"my first try: even frames go to the monitor and odd frames to the tv. one stutter and every frame after it lands on the wrong screen. this is the screen swapping we hit while playing."};function C(e){E=e,G.textContent=H[e],e==="count"&&c%2!==a&&c++,t.querySelectorAll("[data-m]").forEach(s=>{s.classList.toggle("on",s.dataset.m===e),s.setAttribute("aria-pressed",String(s.dataset.m===e))}),T.textContent=e==="tag"?"rule: read the tag colour":"rule: even frame → monitor, odd → tv"}function b(){c++,L++;const e=w||L%11===0;w=!1,e||(a=1-a);const s=E==="tag"?a:c%2;$.src=y[a],I.style.background=q[a],$.parentNode.querySelector(".who").textContent="p"+(a+1),_.textContent=`frame ${c} · player ${a+1}’s camera${e?" · stutter":""}`,u.unshift({cam:a,to:s,stutter:e,n:c}),u=u.slice(0,5),M.innerHTML=u.map((r,D)=>`<div class="cx-bf${D?"":" new"}${r.cam!==r.to?" bad":""}"><span class="cx-fr"><img src="${y[r.cam]}" alt=""><i style="background:${q[r.cam]}"></i><b class="who">p${r.cam+1}</b></span><span>${r.n} → ${r.to?"tv":"monitor"}${r.stutter?" · stutter":""}</span></div>`).join("");const n=N[s],d=a===s;n.querySelector("img").src=y[a],n.querySelector(".who").textContent="p"+(a+1),n.classList.toggle("bad",!d),n.classList.remove("flash"),n.offsetWidth,n.classList.add("flash"),n.querySelector(".cx-st").textContent=d?`showing player ${s+1} · correct`:`showing player ${a+1} · wrong screen`}t.querySelectorAll("[data-m]").forEach(e=>e.addEventListener("click",()=>C(e.dataset.m))),t.querySelector('[data-act="stutter"]').addEventListener("click",()=>{w=!0}),C("tag"),b(),b(),g.push(setInterval(()=>{x&&b()},700));const l=t.querySelector('[data-act="city"]'),f=t.querySelector(".cx-city");l.addEventListener("click",()=>{if(i){i(),i=null,f.innerHTML="",l.textContent="open the browser version";return}l.textContent="loading…",O(()=>import("./coop-city-UETk9zCg.js"),__vite__mapDeps([0,1])).then(e=>{t.isConnected&&(i=e.mount(f),l.textContent="close the browser version")}).catch(()=>{l.textContent="open the browser version",f.innerHTML='<p class="m">the browser version did not load. try again.</p>'})});let x=!0;const j=new IntersectionObserver(e=>{x=e.some(s=>s.isIntersecting)});return j.observe(t),()=>{g.forEach(clearInterval),j.disconnect(),i&&i()}}export{B as mount};
