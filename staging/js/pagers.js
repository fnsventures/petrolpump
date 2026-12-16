"use strict";function mountLoadMorePager(t,{infoId:e,buttonId:i,onMore:o}){if(!t)return{info:null,button:null};if(!t.querySelector(".pagination-controls")){const n=document.createElement("div");n.className="pagination-controls",n.innerHTML=`
      <div class="pagination-info">
        <span id="${e}" class="muted"></span>
      </div>
      <button type="button" id="${i}" class="button-secondary hidden">Load more</button>
    `,t.appendChild(n),o&&n.querySelector("button")?.addEventListener("click",o)}return{info:document.getElementById(e),button:document.getElementById(i)}}function syncLoadMorePager({info:t,button:e,extraInfo:i,shown:o,total:n,hasMore:d,noun:s="entries"}){const c=n>0?`Showing ${Math.min(o,n)} of ${n} ${s}`:"";t&&(t.textContent=c),i&&(i.textContent=c),e&&(e.disabled=!1,e.textContent="Load more",e.classList.toggle("hidden",!(d&&o>0)))}function mountWindowPager(t,{infoId:e,backId:i,moreId:o,onBack:n,onMore:d}){if(!t)return{info:null,back:null,more:null};if(!t.querySelector(".pagination-controls")){const s=document.createElement("div");s.className="pagination-controls",s.innerHTML=`
      <div class="pagination-info">
        <span id="${e}" class="muted"></span>
      </div>
      <div class="pagination-buttons">
        <button type="button" id="${i}" class="button-secondary hidden">Back</button>
        <button type="button" id="${o}" class="button-secondary hidden">Load more</button>
      </div>
    `,t.appendChild(s),n&&document.getElementById(i)?.addEventListener("click",n),d&&document.getElementById(o)?.addEventListener("click",d)}return{info:document.getElementById(e),back:document.getElementById(i),more:document.getElementById(o)}}function syncWindowPager({info:t,back:e,more:i,page:o,pageSize:n,total:d,singlePageText:s,moreLabel:c}){const l=d>0?Math.ceil(d/n):0;if(t)if(!d)t.textContent="";else if(l<=1&&s)t.textContent=s;else{const u=o*n+1,r=Math.min((o+1)*n,d);t.textContent=`Showing ${u}\u2013${r} of ${d}`}const a=l>1;e&&(e.disabled=o<=0,e.classList.toggle("hidden",!a)),i&&(i.disabled=o>=l-1,c&&(i.textContent=c),i.classList.toggle("hidden",!a))}
