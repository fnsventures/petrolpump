"use strict";(function(){const y="salary";let i=null,p=!1;const c=new Map,h=`
    <div class="app-modal-backdrop" data-quick-close></div>
    <div class="card app-modal-panel quick-add-panel">
      <div class="app-modal-head">
        <h2 id="quick-add-title">Quick add \xB7 today</h2>
        <button type="button" class="app-modal-close" data-quick-close aria-label="Close"><span class="icon icon--close" aria-hidden="true"></span></button>
      </div>
      <div class="quick-add-tabs" role="tablist" aria-label="What to add">
        <button type="button" role="tab" class="quick-add-tab is-active" aria-selected="true" data-quick-tab="credit">Credit sale</button>
        <button type="button" role="tab" class="quick-add-tab" aria-selected="false" data-quick-tab="expense">Expense</button>
      </div>

      <form id="quick-add-credit" class="form" data-quick-form="credit" autocomplete="off" novalidate>
        <div class="form-grid">
          <div class="form-field form-field-span">
            <label for="quick-credit-customer">Customer</label>
            <input id="quick-credit-customer" name="customer" type="text" list="quick-credit-customers" required maxlength="120" autocomplete="off" />
            <datalist id="quick-credit-customers"></datalist>
          </div>
          <div class="form-field">
            <label for="quick-credit-fuel">Fuel</label>
            <select id="quick-credit-fuel" name="fuel">
              <option value="HSD" selected>Diesel (HSD)</option>
              <option value="MS">Petrol (MS)</option>
            </select>
          </div>
          <div class="form-field">
            <label for="quick-credit-amount">Amount (\u20B9)</label>
            <input id="quick-credit-amount" name="amount" type="text" inputmode="decimal" required placeholder="0" aria-describedby="quick-credit-words" />
            <span id="quick-credit-words" class="muted text-sm" aria-live="polite"></span>
          </div>
          <div class="form-field form-field-span">
            <label for="quick-credit-vehicle">Vehicle no. <span class="optional-label">(opt.)</span></label>
            <input id="quick-credit-vehicle" name="vehicle" type="text" maxlength="32" autocapitalize="characters" placeholder="WB12AB3456" />
          </div>
        </div>
        <p class="error hidden" data-quick-error role="alert"></p>
        <button type="submit" class="quick-add-save">Save sale</button>
      </form>

      <form id="quick-add-expense" class="form hidden" data-quick-form="expense" autocomplete="off" novalidate>
        <div class="form-grid">
          <div class="form-field">
            <label for="quick-expense-category">Category</label>
            <select id="quick-expense-category" name="category" required><option value="">Loading\u2026</option></select>
          </div>
          <div class="form-field">
            <label for="quick-expense-amount">Amount (\u20B9)</label>
            <input id="quick-expense-amount" name="amount" type="text" inputmode="decimal" required placeholder="0" />
          </div>
          <div class="form-field form-field-span">
            <label for="quick-expense-note">Description <span class="optional-label">(opt.)</span></label>
            <input id="quick-expense-note" name="description" type="text" maxlength="500" />
          </div>
        </div>
        <p class="error hidden" data-quick-error role="alert"></p>
        <button type="submit" class="quick-add-save">Save expense</button>
      </form>
    </div>`;function d(e){const t=Number(String(e||"").trim().replace(/,/g,""));return Number.isFinite(t)?Math.round(t*100)/100:NaN}function n(e,t){const a=e.querySelector("[data-quick-error]");a&&(a.textContent=t,a.classList.toggle("hidden",!t))}function m(e){i&&(i.querySelectorAll("[data-quick-tab]").forEach(t=>{const a=t,r=a.dataset.quickTab===e;a.classList.toggle("is-active",r),a.setAttribute("aria-selected",r?"true":"false")}),i.querySelectorAll("[data-quick-form]").forEach(t=>{const a=t;a.classList.toggle("hidden",a.dataset.quickForm!==e)}),e==="expense"&&S(),i.querySelector(`[data-quick-form="${e}"] input, [data-quick-form="${e}"] select`)?.focus())}async function S(){if(p||!i)return;const e=i.querySelector("#quick-expense-category");if(!e)return;const{data:t,error:a}=await window.supabaseClient.from("expense_categories").select("name, label").order("sort_order",{ascending:!0}).order("label",{ascending:!0}).limit(LOOKUP_ROW_LIMIT);if(a){AppError.report(a,{context:"quickAdd.loadCategories"}),setHtml(e,html`<option value="">Could not load categories</option>`);return}const r=(t||[]).filter(o=>o.name!==y);setHtml(e,html`<option value="">Select category</option>${r.map(o=>html`<option value="${o.name}">${o.label}</option>`)}`),p=!0}const f=debounce(async e=>{if(i)try{const t=await searchCreditCustomers(e);c.clear();for(const r of t){const o=normCustomerName(r.customer_name);c.has(o)||c.set(o,r)}const a=i.querySelector("#quick-credit-customers");a&&setHtml(a,html`${[...c.values()].map(r=>html`<option value="${r.customer_name}"></option>`)}`)}catch(t){AppError.report(t,{context:"quickAdd.searchCustomers"})}},200);function b(){if(!i)return;const e=i.querySelector("#quick-credit-amount"),t=i.querySelector("#quick-credit-words");if(!e||!t)return;const a=d(e.value);t.textContent=a>=1e3?amountInWordsINR(a):""}async function x(e){const t=new FormData(e),a=String(t.get("customer")||"").trim().replace(/\s+/g," "),r=d(String(t.get("amount")||""));if(!a)return n(e,"Enter the customer.");if(!(r>0))return n(e,"Enter an amount greater than 0.");const o=c.get(normCustomerName(a))||null,s=o?Number(o.amount_due||0)-Number(o.prepaid_balance||0):0,u=Number(o?.credit_limit||0);if(o){if(u>0&&s+r>u&&!await AppDialog.confirm(`${a} has a credit limit of ${formatCurrency(u)}. This sale goes over it. Save ${formatCurrency(r)} anyway?`,{title:"Over credit limit",confirmLabel:"Save sale"}))return}else if(!await AppDialog.confirm(`Create a new customer \u201C${a}\u201D and record ${formatCurrency(r)}?`,{title:"New customer",confirmLabel:"Save sale"}))return;const v={p_customer_name:a,p_transaction_date:getLocalDateString(),p_amount:r,p_fuel_type:String(t.get("fuel")||"HSD"),p_vehicle_no:String(t.get("vehicle")||"").trim()||null},{error:g}=await window.supabaseClient.rpc("add_credit_entry",{...v,p_request_id:formRequestId(e,v)});if(g)throw g;clearFormRequestId(e);try{localStorage.setItem("credit-updated",String(Date.now()))}catch{}return`Credit ${formatCurrency(r)} for ${a} saved.`}async function C(e){const t=new FormData(e),a=String(t.get("category")||""),r=d(String(t.get("amount")||""));if(!a)return n(e,"Choose a category.");if(!(r>0))return n(e,"Enter an amount greater than 0.");const o={p_date:getLocalDateString(),p_category:a,p_amount:r,p_description:String(t.get("description")||"").trim()||null},{error:s}=await window.supabaseClient.rpc("add_expense",{...o,p_request_id:formRequestId(e,o)});if(s)throw s;clearFormRequestId(e);try{localStorage.setItem("expenses-updated",String(Date.now()))}catch{}return`Expense ${formatCurrency(r)} saved.`}async function w(e){e.preventDefault();const t=e.target,a=t.querySelector(".quick-add-save");if(a?.disabled)return;n(t,"");const r=a?.textContent||"";a&&(a.disabled=!0,a.textContent="Saving\u2026");try{const o=t.dataset.quickForm==="credit"?await x(t):await C(t);if(!o)return;typeof CacheInvalidation<"u"&&CacheInvalidation.invalidate("operational"),t.reset(),b(),q(),AppDialog.toast(o,"success"),document.dispatchEvent(new CustomEvent("bpf:quick-added",{detail:{kind:t.dataset.quickForm}}))}catch(o){AppError.report(o,{context:`quickAdd.${t.dataset.quickForm}`}),n(t,AppError.getUserMessage(o)||"Could not save. Try again.")}finally{a&&(a.disabled=!1,a.textContent=r)}}function q(){i&&AppDialog.hide(i)}function _(){if(i)return i;i=document.createElement("dialog"),i.className="app-modal app-modal-shell quick-add",i.setAttribute("aria-labelledby","quick-add-title"),setHtml(i,trustedHtml(h)),document.body.appendChild(i),i.addEventListener("click",t=>{const a=t.target;a.closest("[data-quick-close]")&&q();const r=a.closest("[data-quick-tab]");r?.dataset.quickTab&&m(r.dataset.quickTab)}),i.querySelectorAll("form").forEach(t=>t.addEventListener("submit",a=>{w(a)}));const e=i.querySelector("#quick-credit-customer");return e?.addEventListener("input",()=>f(e.value)),i.querySelector("#quick-credit-amount")?.addEventListener("input",b),i}function k(e="credit"){const t=_();AppDialog.show(t,{focus:!1}),m(e),f("")}function A(){if(!document.body.classList.contains("has-app-tabbar")||document.getElementById("quick-add-fab"))return;const e=document.createElement("button");e.type="button",e.id="quick-add-fab",e.className="quick-add-fab no-print",e.setAttribute("aria-label","Quick add credit sale or expense"),e.setAttribute("aria-haspopup","dialog"),e.textContent="+",e.addEventListener("click",()=>k()),document.body.appendChild(e)}function l(){window.supabaseClient&&A()}window.QuickAdd={open:k,init:l},document.readyState==="loading"?document.addEventListener("DOMContentLoaded",l):l()})();
