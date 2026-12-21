"use strict";function mountLoadMorePager(t,{infoId:e,buttonId:o,onMore:i}){if(!t)return{info:null,button:null};if(!t.querySelector(".pagination-controls")){const n=document.createElement("div");n.className="pagination-controls",n.innerHTML=`
      <div class="pagination-info">
        <span id="${e}" class="muted"></span>
      </div>
      <button type="button" id="${o}" class="button-secondary hidden">Load more</button>
    `,t.appendChild(n),i&&n.querySelector("button")?.addEventListener("click",i)}return{info:document.getElementById(e),button:document.getElementById(o)}}function syncLoadMorePager({info:t,button:e,extraInfo:o,shown:i,total:n,hasMore:a,noun:d="entries"}){const s=n>0?`Showing ${Math.min(i,n)} of ${n} ${d}`:"";t&&(t.textContent=s),o&&(o.textContent=s),e&&(e.disabled=!1,e.textContent="Load more",e.classList.toggle("hidden",!(a&&i>0)))}function mountWindowPager(t,{infoId:e,backId:o,moreId:i,onBack:n,onMore:a}){if(!t)return{info:null,back:null,more:null};if(!t.querySelector(".pagination-controls")){const d=document.createElement("div");d.className="pagination-controls",d.innerHTML=`
      <div class="pagination-info">
        <span id="${e}" class="muted"></span>
      </div>
      <div class="pagination-buttons">
        <button type="button" id="${o}" class="button-secondary hidden">Back</button>
        <button type="button" id="${i}" class="button-secondary hidden">Load more</button>
      </div>
    `,t.appendChild(d),n&&document.getElementById(o)?.addEventListener("click",n),a&&document.getElementById(i)?.addEventListener("click",a)}return{info:document.getElementById(e),back:document.getElementById(o),more:document.getElementById(i)}}function syncWindowPager({info:t,back:e,more:o,page:i,pageSize:n,total:a,singlePageText:d,moreLabel:s}){const c=a>0?Math.ceil(a/n):0;if(t)if(!a)t.textContent="";else if(c<=1&&d)t.textContent=d;else{const u=i*n+1,r=Math.min((i+1)*n,a);t.textContent=`Showing ${u}\u2013${r} of ${a}`}const l=c>1;e&&(e.disabled=i<=0,e.classList.toggle("hidden",!l)),o&&(o.disabled=i>=c-1,s&&(o.textContent=s),o.classList.toggle("hidden",!l))}
