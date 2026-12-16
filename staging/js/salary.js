"use strict";function normalizeSalaryMonth(s){if(!s)return"";const[r,d]=String(s).split("-");if(!r||!d)return"";const m=String(d).padStart(2,"0").slice(0,2);return`${r}-${m}-01`}function salaryMonthKey(s){const r=normalizeSalaryMonth(s);return r?r.slice(0,7):""}function suggestPaymentDate(s){const r=getLocalDateString(),d=salaryMonthKey(s),m=r.slice(0,7);if(!d||d===m)return r;if(d<m){const[u,f]=d.split("-").map(Number);return toLocalDateString(new Date(u,f,0))}return r}function isMissingSalaryMonthColumn(s){const r=String(s?.message||"");return/salary_month/i.test(r)||s?.code==="PGRST204"}function getStaffSalaryMonthContext(s,r,d,m,u){const f=computeSalaryBalance(s.monthly_salary,r,s,d,m,{lopExcluded:u}),h=salaryStatusFromBalance(f);return{label:h.label,className:h.className,payable:f.salary,pending:h.pending,advance:h.advance,paid:Number(r??0),balance:f}}const SALARY_SLIP_PRINT_CSS="css/salary-slip-print.css?v=813694b63a";function slipAssetUrl(s){return new URL(s,window.location.href).href}function getPfSettings(){const s=PumpSettings.getStation(),r=AppConfig.DEFAULT_STATION;return{establishmentCode:(s.pfEstablishmentCode||r.pfEstablishmentCode||"").trim()}}function roundMoney(s){return PayrollRules.roundMoney(s)}function computePfBreakdown(s,r){const d=roundMoney(Math.max(0,Number(s??0))),m=roundMoney(Math.max(0,Number(r?.pf_contribution??0))),u=d>0?Math.min(m,d):0,f=m,h=roundMoney(Math.max(0,d-u));return{gross:d,employeePf:u,employerPf:f,netSalary:h,fixedAmount:m}}function getPayPeriodLabel(s){if(!s)return"\u2014";const[r,d]=s.split("-").map(Number),m=new Date(r,d-1,1),u=new Date(r,d,0),f=h=>h.toLocaleDateString("en-IN",{day:"2-digit",month:"short",year:"numeric"});return`${f(m)} \u2013 ${f(u)}`}function monthPayFor(s,r,d){return typeof PayrollRules>"u"?null:PayrollRules.computeMonthPay(s,d||[],r)}function computeSalaryBalance(s,r,d,m,u,f){const h=Number(s??0),A=d?computePfBreakdown(h,d):{employeePf:0,employerPf:0,netSalary:h,gross:h,fixedAmount:0},S=monthPayFor(h,m,u),P=S&&typeof PayrollRules<"u"?PayrollRules.applyLopExclusion(S,f?.lopExcluded===!0):S,k=typeof PayrollRules<"u"?PayrollRules.settleTakeHome(h,P?.lopAmount||0,P?.overDutyAmount||0,A.employeePf):{gross:h,earnings:h,lopAmount:0,overDutyAmount:0,beforePf:h,employeePf:A.employeePf,net:A.netSalary},_=k.net,C=Number(r??0),B=Math.max(0,_-C),z=Math.max(0,C-_);return{salary:_,gross:h,totalPaid:C,pending:B,advance:z,pf:A,pay:P,settled:k}}function salaryStatusFromBalance(s){const{salary:r,gross:d,totalPaid:m,pending:u,advance:f,settled:h}=s;return d>0||(h?.overDutyAmount||0)>0?r<=.009&&m<=.009?{label:"Nothing payable",className:"salary-status--none",pending:u,advance:f}:f>.009?{label:"Advance paid",className:"salary-status--advance",pending:u,advance:f}:u<=.009?{label:"Fully paid",className:"salary-status--paid",pending:u,advance:f}:m>0?{label:"Partial",className:"salary-status--partial",pending:u,advance:f}:{label:"Unpaid",className:"salary-status--unpaid",pending:u,advance:f}:{label:"No salary set",className:"salary-status--none",pending:u,advance:f}}function paymentsForEmployee(s,r){return(s||[]).filter(d=>d.employee_id===r).sort((d,m)=>String(d.date).localeCompare(String(m.date)))}function salaryDeleteButtonHtml(s,r,d){if(!d||!s?.id)return"";const m=r?.name||"staff";return AdminDelete.buttonHtml({selector:"salary-delete-btn",data:{paymentId:s.id,staffName:m,date:s.date,amount:s.amount},title:"Delete payment (admin)"})}function getStaffBalanceForMonth(s,r,d,m,u,f){const h=(d||[]).find(k=>k.id===s);if(!h)return null;const S=paidByStaffInRange(r).get(s)||0,P=computeSalaryBalance(h.monthly_salary,S,h,m,u,{lopExcluded:f});return{staff:h,paid:S,...P,status:salaryStatusFromBalance(P)}}function paidByStaffInRange(s){const r=new Map;return(s||[]).forEach(d=>{const m=d.employee_id;r.set(m,(r.get(m)||0)+Number(d.amount??0))}),r}function buildSlipRef(s,r){const d=String(s||"").replace(/-/g,"").slice(0,8).toUpperCase();return`SAL-${r.replace("-","")}-${d}`}function slipAttendanceBlock(s){if(!s||typeof PayrollRules>"u"||!s.lossOfPayEnabled&&!s.overDutyEnabled)return"";const r=s.counts||{},d=s.lossOfPayEnabled?`Leave ${PayrollRules.leaveUsageLabel(s)}`:`Leave ${PayrollRules.formatDayCount(r.leave)}`,m=[`Present ${r.present}`,`Half-day ${r.half}`,d];s.overDutyEnabled&&m.push(`Over duty ${PayrollRules.formatDayCount(s.overDutyDays)}`);const u=s.config?.dayRateBasis==="fixed"?"fixed":"calendar";m.push(`Day rate ${formatCurrency(s.perDay)} (${s.divisor} ${u} days)`);const f=s.lossOfPayEnabled?PayrollRules.lopBreakdownLabel(s):"";return`<div class="salary-slip-attendance"><strong>Attendance.</strong> ${escapeHtml(m.join(" \xB7 "))}.${f?` ${escapeHtml(f)}.`:""}</div>`}function buildSalarySlipHtml(s,r,d,m,u){const f=formatMonthLabel(d),h=getPayPeriodLabel(d),A=r.reduce((H,N)=>H+Number(N.amount??0),0),S=computeSalaryBalance(s.monthly_salary,A,s,d,m,u),P=S.pf,{pending:k,advance:_,pay:C,settled:B}=S,z=B.net,Q=PumpSettings.getStationGstin(),F=getPfSettings(),dt=PumpSettings.getStationAddress(),it=PumpSettings.getStationContactLine(),ct=buildSlipRef(s.id,d),X=formatDisplayDate(getLocalDateString()),W=s.pf_number?.trim()||"",ot=s.pan_number?.trim()||"",Z=s.phone_number?.trim()||"",x=s.address?.trim()||"",q=[];Q&&q.push(`<span>GSTIN: ${escapeHtml(Q)}</span>`),F.establishmentCode&&q.push(`<span>PF Est. code: ${escapeHtml(F.establishmentCode)}</span>`);const O=r.length?r.map((H,N)=>`
        <tr>
          <td>${N+1}</td>
          <td>${escapeHtml(formatDisplayDate(H.date))}</td>
          <td class="num">${formatCurrency(H.amount)}</td>
          <td>${escapeHtml(H.note||"\u2014")}</td>
        </tr>`).join(""):'<tr><td colspan="4" class="salary-slip-empty-cell">No salary disbursements recorded for this month</td></tr>',K=_>.009?`<tr class="salary-slip-summary-balance"><td>Advance paid (over net salary)</td><td>${formatCurrency(_)}</td></tr>`:k>.009?`<tr class="salary-slip-summary-balance"><td>Balance payable (net)</td><td>${formatCurrency(k)}</td></tr>`:'<tr class="salary-slip-summary-paid"><td>Balance payable (net)</td><td>\u20B9 0.00 \u2014 Settled</td></tr>',V=P.employerPf>0?`
      <div class="salary-slip-employer">
        <p class="salary-slip-employer-title">Employer contribution (statutory)</p>
        <table>
          <tr>
            <td>Employer PF (fixed monthly)</td>
            <td>${formatCurrency(P.employerPf)}</td>
          </tr>
        </table>
        <p class="salary-slip-employer-note">Employer PF is deposited to EPFO separately and is not deducted from employee take-home pay.</p>
      </div>`:"";return`
    <article class="salary-slip-sheet" data-slip-ref="${escapeHtml(ct)}">
      <header class="salary-slip-head">
        <div class="salary-slip-letterhead">
          <img src="${PrintUtils.getStationLogoPrintUrl()}" alt="Bishnupriya Fuels" class="station-logo salary-slip-logo" width="128" height="128" />
          <div class="salary-slip-letterhead-text">
            <h1 class="salary-slip-station">${escapeHtml(PumpSettings.getStationLegalName())}</h1>
            <p class="salary-slip-dealer">${escapeHtml(PumpSettings.getStationTagline())}</p>
            ${dt?`<p class="salary-slip-address">${escapeHtml(dt)}</p>`:""}
            ${it?`<p class="salary-slip-contact">${escapeHtml(it)}</p>`:""}
            ${q.length?`<p class="salary-slip-statutory">${q.join("")}</p>`:""}
          </div>
        </div>
      </header>

      <div class="salary-slip-title-band">
        <h2 class="salary-slip-doc-title">Salary slip</h2>
        <p class="salary-slip-doc-meta">
          <strong>Slip no.</strong> ${escapeHtml(ct)} &nbsp;\xB7&nbsp;
          <strong>Pay period</strong> ${escapeHtml(h)} &nbsp;\xB7&nbsp;
          <strong>Generated</strong> ${escapeHtml(X)}
        </p>
      </div>

      <dl class="salary-slip-employee">
        <div>
          <dt>Employee name</dt>
          <dd>${escapeHtml(s.name)}</dd>
        </div>
        <div>
          <dt>Designation</dt>
          <dd>${escapeHtml(s.role_display||"\u2014")}</dd>
        </div>
        <div>
          <dt>Salary month</dt>
          <dd>${escapeHtml(f)}</dd>
        </div>
        <div>
          <dt>PF / UAN no.</dt>
          <dd class="salary-slip-mono">${W?escapeHtml(W):"\u2014"}</dd>
        </div>
        <div>
          <dt>PAN</dt>
          <dd class="salary-slip-mono">${ot?escapeHtml(ot):"\u2014"}</dd>
        </div>
        <div>
          <dt>Mobile</dt>
          <dd>${Z?escapeHtml(Z):"\u2014"}</dd>
        </div>
        <div>
          <dt>Address</dt>
          <dd>${x?escapeHtml(x):"\u2014"}</dd>
        </div>
        <div>
          <dt>PF wage (gross)</dt>
          <dd>${formatCurrency(P.gross)}</dd>
        </div>
      </dl>

      ${slipAttendanceBlock(C)}

      <div class="salary-slip-pay-grid">
        <div class="salary-slip-pay-col">
          <p class="salary-slip-pay-col-title">Earnings</p>
          <table class="salary-slip-pay-table">
            <tr>
              <td>Gross salary</td>
              <td>${formatCurrency(P.gross)}</td>
            </tr>
            ${C?.overDutyAmount>0?`<tr><td>Over duty (${escapeHtml(PayrollRules.formatDayCount(C.overDutyDays))} day \xD7 ${formatCurrency(C.perDay)})</td><td>${formatCurrency(C.overDutyAmount)}</td></tr>`:""}
            <tr class="salary-slip-pay-total">
              <td>Total earnings</td>
              <td>${formatCurrency(B.earnings)}</td>
            </tr>
          </table>
        </div>
        <div class="salary-slip-pay-col salary-slip-pay-col--deductions">
          <p class="salary-slip-pay-col-title">Deductions</p>
          <table class="salary-slip-pay-table">
            ${C?.lopExcluded?`<tr><td>Loss of pay excluded (${escapeHtml(PayrollRules.formatDayCount(C.lopDays))} day, not deducted)</td><td>\u20B9 0.00</td></tr>`:C?.lopAmount>0?`<tr><td>Loss of pay (${escapeHtml(PayrollRules.formatDayCount(C.lopDays))} day \xD7 ${formatCurrency(C.perDay)})</td><td>${formatCurrency(C.lopAmount)}</td></tr>`:""}
            <tr>
              <td>Employee PF (fixed monthly)</td>
              <td>${formatCurrency(B.employeePf)}</td>
            </tr>
            <tr class="salary-slip-pay-total">
              <td>Total deductions</td>
              <td>${formatCurrency(roundMoney((C?.lopAmount||0)+B.employeePf))}</td>
            </tr>
          </table>
        </div>
      </div>

      ${V}

      <div class="salary-slip-net-box">
        <span class="salary-slip-net-label">Net salary (take-home)</span>
        <span class="salary-slip-net-amount">${formatCurrency(z)}</span>
      </div>
      <p class="salary-slip-words"><strong>In words:</strong> ${escapeHtml(amountInWordsINR(z))}</p>

      <p class="salary-slip-section-title">Salary disbursements (${escapeHtml(f)})</p>
      <table class="salary-slip-payments salary-slip-payments--cols">
        <thead>
          <tr>
            <th>#</th>
            <th>Payment date</th>
            <th class="num">Amount (\u20B9)</th>
            <th>Remarks</th>
          </tr>
        </thead>
        <tbody>${O}</tbody>
        <tfoot>
          <tr>
            <td colspan="2">Total disbursed</td>
            <td class="num">${formatCurrency(A)}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>

      <table class="salary-slip-summary">
        <tr class="salary-slip-summary-net">
          <td>Net salary for month</td>
          <td>${formatCurrency(z)}</td>
        </tr>
        <tr class="salary-slip-summary-total">
          <td>Total disbursed this month</td>
          <td>${formatCurrency(A)}</td>
        </tr>
        ${K}
      </table>

      <footer class="salary-slip-foot">
        <div class="salary-slip-sign">
          <span class="salary-slip-sign-line"></span>
          <span class="salary-slip-sign-label">Employee signature</span>
        </div>
        <div class="salary-slip-sign">
          <span class="salary-slip-sign-line"></span>
          <span class="salary-slip-sign-label">For ${escapeHtml(PumpSettings.getStationLegalName())}<br />Authorised signatory</span>
        </div>
      </footer>
      <p class="salary-slip-note">Computer-generated salary slip. PF is the fixed monthly amount, capped so take-home is not negative. Loss of pay and over duty use marked attendance only; unmarked days are ignored.${C?.lopExcluded?` Calculated loss of pay (${escapeHtml(formatCurrency(C.suggestedLopAmount))}) was excluded from this month's salary.`:""} Disbursement rows are payments recorded for ${escapeHtml(f)}.</p>
    </article>`}let salarySlipPrintCssCache=null;async function getSalarySlipPrintCssText(){if(salarySlipPrintCssCache)return salarySlipPrintCssCache;const s=slipAssetUrl(SALARY_SLIP_PRINT_CSS),r=await fetch(s,{cache:"default"});if(!r.ok)throw new Error("Could not load salary slip print styles.");return salarySlipPrintCssCache=await r.text(),salarySlipPrintCssCache}async function runSalarySlipPrint(s,r,d,m){let u=m,f=!1;if(typeof PayrollRules<"u"){const S=PayrollRules.fetchLopExclusions(window.supabaseClient,d).catch(_=>(AppError.report(_,{context:"printSalarySlipExclusions"}),{ids:new Set,ready:!0})),[P,k]=await Promise.all([u?Promise.resolve(null):PayrollRules.fetchMonthAttendance(window.supabaseClient,d),S]);u||(u=P?.byEmployee.get(s.id)||[]),f=k.ids.has(s.id)}const[h,A]=await Promise.all([Promise.resolve(buildSalarySlipHtml(s,r,d,u||[],{lopExcluded:f})),getSalarySlipPrintCssText()]);await PrintUtils.printInIframe({title:PrintUtils.buildPrintFilename("salary-slip",s.name||"staff",d),bodyHtml:h,cssText:A,iframeTitle:"Salary slip print",imageSelectors:PrintUtils.PRINT_LOGO_IMAGE_SELECTORS})}document.addEventListener("DOMContentLoaded",async()=>{await window.configPromise;const s=await requireAuth({allowedRoles:["admin","supervisor"],onDenied:"dashboard.html",pageName:"salary"});if(!s)return;applyRoleVisibility(s.role);const r=s.role==="admin";async function d(t){if(!t||!window.supabaseClient)return null;const{data:e,error:a}=await window.supabaseClient.from("day_closing").select("certified, night_cash_collection_id").eq("date",t).maybeSingle();return a||!e?null:e.certified?"certified":!r&&e.night_cash_collection_id?"collected":null}function m(t,e){const a=formatDisplayDate(e);return t==="collected"?`Night cash for ${a} is already collected, so that day is closed.`:`Day closing for ${a} is certified and locked.`}typeof loadPumpSettings=="function"&&await loadPumpSettings(),typeof initPageSections=="function"&&initPageSections({defaultSection:"summary",validSections:["summary","record","recent","short-excess"],onSectionChange:t=>{t==="short-excess"&&St(T())}});const u=document.getElementById("salary-payment-form"),f=document.getElementById("salary-payment-success"),h=document.getElementById("salary-payment-error"),A=document.getElementById("payment-staff"),S=document.getElementById("payment-date"),P=document.getElementById("payment-amount"),k=document.getElementById("payment-fill-remaining"),_=document.getElementById("payment-month-hint"),C=document.getElementById("salary-month-month"),B=document.getElementById("salary-month-year"),z=document.getElementById("salary-record-form-slot"),Q=document.getElementById("salary-detail-pay-host"),F=document.getElementById("salary-detail-overlay"),dt=document.getElementById("salary-detail-backdrop"),it=document.getElementById("salary-detail-close"),ct=document.getElementById("salary-detail-dismiss"),X=document.getElementById("salary-detail-print-slip"),W=document.getElementById("salary-detail-add-payment");S&&initPersistedDateInput(S,RECORD_DATE_KEYS.salaryPayment);const ot=new Date,Z=`${ot.getFullYear()}-${String(ot.getMonth()+1).padStart(2,"0")}`;if(populateMonthYearSelects(C,B),writeMonthYearValue(C,B,Z),pt(),typeof mountMonthStepper=="function"){const t=()=>addMonthsToMonthValue(typeof getLocalDateString=="function"?getLocalDateString().slice(0,7):Z,1);mountMonthStepper(C,B,{max:t})}let x=[],q=null,O=[],K=new Map,V="",H="",N=null,j=new Set,bt="",rt=!0;function vt(t){return j.has(t)}function Ct(t,e){if(!r||!e?.lossOfPayEnabled)return"";const a=Number(e.suggestedLopAmount??e.lopAmount)||0;if(a<=0||!rt)return"";const o=e.lopExcluded?"0":"1",n=e.lopExcluded?"Include in salary":"Exclude from salary";return`<div class="salary-lop-actions"><button type="button" class="button-secondary button-small salary-lop-toggle" data-staff-id="${escapeHtml(t)}" data-exclude="${o}" data-amount="${a}">${n}</button></div>`}function At(){if(rt)return;const t="Loss-of-pay exclusions need the latest database update. Calculated loss of pay is still deducted.";H=H?`${H} ${t}`:t}async function Lt(t,e){if(bt=salaryMonthKey(t),rt=!0,typeof PayrollRules>"u"||!PayrollRules.getPayrollConfig().lossOfPayEnabled)return j=new Set,j;try{const a=await PayrollRules.fetchLopExclusions(window.supabaseClient,t,e);j=a.ids,rt=a.ready!==!1}catch(a){j=new Set,rt=!1,AppError.report(a,{context:"loadLopExclusions"})}return j}async function Et(t,e){if(salaryMonthKey(e)===bt)return j.has(t);if(typeof PayrollRules>"u")return!1;try{return(await PayrollRules.fetchLopExclusions(window.supabaseClient,e)).ids.has(t)}catch(a){return AppError.report(a,{context:"excludedForStaff"}),!1}}async function Ut(t,e,a){const o=normalizeSalaryMonth(e),n=s.session?.user?.id;if(!o||!t||!n)throw new Error("Could not save the loss-of-pay exclusion.");if(a){const{error:c}=await window.supabaseClient.from("salary_lop_exclusions").insert({employee_id:t,salary_month:o,created_by:n});if(c&&c.code!=="23505")throw c;return}const{error:l}=await window.supabaseClient.from("salary_lop_exclusions").delete().eq("employee_id",t).eq("salary_month",o);if(l)throw l}async function xt(t,e,a,o){const n=x.find(p=>p.id===t),l=Number(o)||0,c=formatMonthLabel(e),b=n?.name||"this employee";if(a?await AppDialog.confirm(`Exclude ${formatCurrency(l)} loss of pay from ${b}'s ${c} salary? Payable will not be reduced by that amount.`,{title:"Loss of pay",confirmLabel:"Exclude"}):await AppDialog.confirm(`Include loss of pay in ${b}'s ${c} salary again?`,{title:"Loss of pay",confirmLabel:"Include"}))try{await Ut(t,e,a),a?j.add(t):j.delete(t),PayrollRules.setCachedLopExclusion(e,t,a);const p=T();salaryMonthKey(p)===salaryMonthKey(e)?await ht(p,{refresh:!1}):await ht(p)}catch(p){AppError.report(p,{context:"toggleLopExclusion"}),AppError.showToast(AppError.getUserMessage(p)||"Could not update loss of pay.","error")}}async function Dt(t){if(H="",typeof PayrollRules>"u")return K=new Map,K;try{const e=await PayrollRules.fetchMonthAttendance(window.supabaseClient,t,{force:!0});K=e.byEmployee,V=t,e.overDutyColumnReady===!1&&PayrollRules.getPayrollConfig().overDutyEnabled&&(H="Over duty is turned on, but the database update for over duty is not applied yet. Loss of pay still uses attendance.")}catch(e){K=new Map,V=t,H="Attendance could not be loaded, so loss of pay and over duty are not included.",AppError.report(e,{context:"loadMonthAttendanceMap"})}return K}function yt(t){return K.get(t)||[]}async function $t(t,e){if(V===e)return yt(t);if(typeof PayrollRules>"u")return[];try{return(await PayrollRules.fetchMonthAttendance(window.supabaseClient,e)).byEmployee.get(t)||[]}catch(a){return AppError.report(a,{context:"attendanceRecordsFor"}),[]}}const Mt=document.getElementById("salary-history-actions-head");Mt&&(Mt.textContent=r?"Actions":"Slip");async function qt(t,e){if(!r){AppError.showToast("Only an admin can delete salary payments.","warning");return}if(!t?.id)return;const a=e?.name||"this staff member";if(await AppDialog.confirm(`Delete salary payment of ${formatCurrency(t.amount)} for ${a} on ${formatDisplayDate(t.date)}?

The linked expense entry will also be removed. This cannot be undone.`,{title:"Delete payment",confirmLabel:"Delete",danger:!0}))try{await ActionProgress.track({title:"Deleting",status:"Removing this salary payment\u2026",doneStatus:"Deleted"},async()=>{const{error:n}=await window.supabaseClient.rpc("delete_salary_payment",{p_payment_id:t.id});if(n)throw n;typeof AppCache<"u"&&AppCache&&CacheInvalidation.invalidate("operational"),await nt()})}catch(n){AppError.showToast(AppError.getUserMessage(n),"error"),AppError.report(n,{context:"deleteSalaryPayment",id:t.id})}}function Rt(t){!r||!t||t.dataset.salaryDeleteBound==="1"||(t.dataset.salaryDeleteBound="1",t.addEventListener("click",async e=>{const a=e.target.closest(".salary-delete-btn");if(!a)return;e.stopPropagation(),e.preventDefault();const o=a.getAttribute("data-payment-id"),n=O.find(c=>c.id===o)||await(async()=>{const c=_t();return(await Tt(c)).find(g=>g.id===o)})();if(!n){AppError.showToast("Payment not found. Refresh the page and try again.","error");return}const l=x.find(c=>c.id===n.employee_id);a.disabled=!0;try{await qt(n,l)}finally{a.disabled=!1}}))}function T(){return readMonthYearValue(C,B)||Z}function ut(){return T()}function _t(){return T()}function pt(){const t=formatMonthLabel(T()),e=document.getElementById("salary-history-month");e&&(e.textContent=t);const a=document.getElementById("payment-month-value");a&&(a.textContent=t)}function wt(t){const e=t?Q:z;!e||!u||(u.parentElement!==e&&e.appendChild(u),u.classList.toggle("salary-pay-in-dialog",t),Q&&(Q.hidden=!t))}function mt(t){F&&(wt(!1),N=t,Ht(t,T()),AppDialog.show(F,{focus:"#salary-detail-close",onDismiss:ft}))}function ft(){!F||F.getAttribute("aria-hidden")==="true"||(wt(!1),AppDialog.hide(F),N=null,document.querySelectorAll(".salary-summary-table tbody tr.is-selected").forEach(t=>{t.classList.remove("is-selected")}))}function Ht(t,e){const a=x.find(i=>i.id===t);if(!a)return;const n=paidByStaffInRange(O).get(t)||0,l=getStaffSalaryMonthContext(a,n,e,yt(t),vt(t)),c=paymentsForEmployee(O,t),b=formatMonthLabel(e),g=document.getElementById("salary-detail-title"),p=document.getElementById("salary-detail-subtitle"),D=document.getElementById("salary-detail-stats"),M=document.getElementById("salary-detail-payments-body");g&&(g.textContent=a.name),p&&(p.textContent=`${a.role_display||"Staff"} \xB7 ${b}`);const y=formatCurrency(l.pending),R=l.pending<=.009?"salary-detail-balance is-clear":"salary-detail-balance",Y=l.balance.pf,J=a.pf_number?.trim(),E=l.balance?.pay,G=l.balance?.settled;D&&(D.innerHTML=`
        <div><dt>Gross salary</dt><dd>${formatCurrency(a.monthly_salary)}</dd></div>
        <div><dt>Payable</dt><dd>${formatCurrency(l.payable)}</dd></div>
        <div><dt>PF contribution</dt><dd>${Y.fixedAmount>0?formatCurrency(G?.employeePf??Y.employeePf):'<span class="muted">Not set \u2014 <a href="staff.html">Staff</a></span>'}</dd></div>
        <div><dt>Employer PF</dt><dd>${formatCurrency(Y.employerPf)}</dd></div>
        <div><dt>PF / UAN</dt><dd>${J?escapeHtml(J):'<span class="muted">Not set</span>'}</dd></div>
        <div><dt>Mobile</dt><dd>${a.phone_number?escapeHtml(a.phone_number):'<span class="muted">\u2014</span>'}</dd></div>
        <div><dt>Paid this month</dt><dd>${formatCurrency(n)}</dd></div>
        <div><dt>Remaining</dt><dd class="${R}">${y}</dd></div>
        <div><dt>Status</dt><dd><span class="salary-status ${l.className}">${escapeHtml(l.label)}</span></dd></div>
      `);const I=document.getElementById("salary-detail-adjust");if(I)if(!E||!E.lossOfPayEnabled&&!E.overDutyEnabled)I.hidden=!0,I.innerHTML="";else{const i=E.counts||{};I.hidden=!1,I.innerHTML=`
          <div class="salary-adjust-head">
            <h3>Attendance this month</h3>
            <span class="muted">${escapeHtml(PayrollRules.dayRateLabel(E))} \xB7 ${escapeHtml(formatCurrency(E.perDay))} / day</span>
          </div>
          <dl class="salary-adjust-grid">
            <div><dt>Present</dt><dd>${i.present}</dd></div>
            <div><dt>Half-day</dt><dd>${i.half}</dd></div>
            <div><dt>Leave</dt><dd>${escapeHtml(PayrollRules.leaveUsageLabel(E))}</dd></div>
            <div><dt>Loss of pay</dt><dd class="${E.lopExcluded?"salary-lop-excluded":E.lopAmount>0?"salary-money-deduct":""}">${E.lossOfPayEnabled?E.lopExcluded?`Excluded \xB7 ${escapeHtml(formatCurrency(E.suggestedLopAmount))}`:E.lopAmount>0?`${escapeHtml(PayrollRules.formatDayCount(E.lopDays))} \xB7 ${escapeHtml(formatCurrency(E.lopAmount))}`:"\u2014":"Off"}</dd></div>
            <div><dt>Over duty</dt><dd class="${E.overDutyAmount>0?"salary-money-earn":""}">${E.overDutyEnabled?`${escapeHtml(PayrollRules.formatDayCount(E.overDutyDays))} \xB7 ${escapeHtml(formatCurrency(E.overDutyAmount))}`:"Off"}</dd></div>
          </dl>
          <p class="salary-adjust-note">${escapeHtml(E.lossOfPayEnabled?PayrollRules.lopBreakdownLabel(E):"Loss of pay is off.")} Unmarked days are ignored.</p>
          ${Ct(t,E)}
        `,I.querySelector(".salary-lop-toggle")?.addEventListener("click",$=>{$.stopPropagation();const w=$.currentTarget;xt(t,e,w.getAttribute("data-exclude")==="1",w.getAttribute("data-amount"))})}M&&(c.length?M.innerHTML=c.map(i=>{const $=String(i.note??"").trim();return`
          <li class="salary-payment-line">
            <span class="salary-payment-date">${escapeHtml(formatDisplayDate(i.date))}</span>
            <span class="salary-payment-amount">${formatCurrency(i.amount)}</span>
            <span class="salary-payment-note${$?"":" muted"}" title="${escapeHtml($)}">${escapeHtml($||"\u2014")}</span>
            ${r?`<span class="salary-payment-actions">${salaryDeleteButtonHtml(i,a,!0)}</span>`:""}
          </li>`}).join(""):M.innerHTML='<li class="salary-payment-line salary-payment-line--empty muted">No payments recorded for this month.</li>'),X&&(X.disabled=!1,X.title="",X.onclick=async()=>{try{await runSalarySlipPrint(a,c,e)}catch(i){AppError.report(i,{context:"printSalarySlip"}),AppError.showToast(AppError.getUserMessage(i)||"Could not open the print dialog.","error")}}),W&&(W.disabled=!1,W.title="")}async function It(){try{x=await StaffEmployees.loadActiveEmployees(window.supabaseClient,{isAdmin:r,useCache:!0})}catch(t){AppError.report(t,{context:"loadStaffMembers"}),x=[]}return x}async function jt(t){const e=new Map(x.map(o=>[o.id,o])),a=[...new Set((t||[]).filter(o=>o&&!e.has(o)))];if(!a.length)return e;try{(await StaffEmployees.resolveEmployeesByIds(window.supabaseClient,a)).forEach((n,l)=>e.set(l,n))}catch(o){AppError.report(o,{context:"staffMapForIds"})}return e}function Yt(t,e=!0){if(!t)return;const a=t.value;t.innerHTML=e?'<option value="">Select staff</option>':"",x.forEach(o=>{const n=document.createElement("option");n.value=o.id,n.textContent=`${o.name}${o.role_display?` (${o.role_display})`:""}`,t.appendChild(n)}),a&&x.some(o=>o.id===a)&&(t.value=a)}async function Gt(t,e){const{data:a,error:o}=await fetchAllRows(()=>window.supabaseClient.from("salary_payments").select("id, employee_id, date, amount, note, salary_month").gte("date",t).lte("date",e).order("date",{ascending:!1}).order("id",{ascending:!0}));if(o){if(isMissingSalaryMonthColumn(o)){const{data:n,error:l}=await fetchAllRows(()=>window.supabaseClient.from("salary_payments").select("id, employee_id, date, amount, note").gte("date",t).lte("date",e).order("date",{ascending:!1}).order("id",{ascending:!0}));return l?(AppError.report(l,{context:"loadPaymentsInRange"}),[]):n??[]}return AppError.report(o,{context:"loadPaymentsInRange"}),[]}return a??[]}async function tt(t){const e=normalizeSalaryMonth(t);if(!e)return[];const{data:a,error:o}=await fetchAllRows(()=>window.supabaseClient.from("salary_payments").select("id, employee_id, date, amount, note, salary_month").eq("salary_month",e).order("date",{ascending:!1}).order("id",{ascending:!0}));if(o){if(isMissingSalaryMonthColumn(o)){const[n,l]=t.split("-").map(Number),{start:c,end:b}=getMonthRange(n,l-1);return Gt(c,b)}return AppError.report(o,{context:"loadPaymentsForSalaryMonth"}),[]}return a??[]}async function Pt(t){return t===T()&&O.length?O:tt(t)}async function et(){if(!_)return;const t=A?.value,e=ut();if(!t||!e){_.classList.add("hidden");return}if(!x.find(D=>D.id===t))return;const o=await Pt(e),n=await $t(t,e),l=getStaffBalanceForMonth(t,o,x,e,n,await Et(t,e));if(!l)return;const c=formatMonthLabel(e);let b;(l.gross||0)<=0&&!(l.pay?.overDutyAmount>0)?b="no salary configured":l.status.advance>.009?b=`advance ${formatCurrency(l.status.advance)} paid`:l.pending<=.009?b="fully paid":b=`${formatCurrency(l.pending)} remaining`;const g=[];l.pay?.lopExcluded?g.push(`loss of pay excluded ${formatCurrency(l.pay.suggestedLopAmount)}`):l.pay?.lossOfPayEnabled&&l.pay.lopAmount>0&&g.push(`loss of pay ${formatCurrency(l.pay.lopAmount)}`),l.pay?.overDutyEnabled&&g.push(`over duty ${formatCurrency(l.pay.overDutyAmount)}`);const p=g.length?` \xB7 ${g.join(" \xB7 ")}`:"";_.textContent=`${c}: payable ${formatCurrency(l.salary)}${p} \xB7 ${formatCurrency(l.paid)} paid \xB7 ${b}`,_.classList.remove("hidden")}async function Bt(){const t=A?.value;if(!t){h&&(h.textContent="Select a staff member first.",h.classList.remove("hidden"));return}h?.classList.add("hidden");const e=ut(),a=await Pt(e),o=await $t(t,e),n=getStaffBalanceForMonth(t,a,x,e,o,await Et(t,e));if(!n||n.pending<=.009){P&&(P.value="");return}P&&(P.value=n.pending.toFixed(2))}async function ht(t,e){const a=document.getElementById("salary-summary-body"),o=document.getElementById("salary-kpi-payroll"),n=document.getElementById("salary-kpi-paid"),l=document.getElementById("salary-kpi-pending");if(!a)return;const c=document.getElementById("salary-kpi-lop"),b=document.getElementById("salary-kpi-od"),g=document.getElementById("salary-summary-table"),p=document.getElementById("salary-payroll-note"),D=typeof PayrollRules<"u"?PayrollRules.getPayrollConfig():null;if(g?.classList.toggle("show-lop",!!D?.lossOfPayEnabled),g?.classList.toggle("show-od",!!D?.overDutyEnabled),document.getElementById("salary-kpi-lop-card")?.classList.toggle("hidden",!D?.lossOfPayEnabled),document.getElementById("salary-kpi-od-card")?.classList.toggle("hidden",!D?.overDutyEnabled),!x.length){a.innerHTML='<tr><td colspan="9" class="muted">Add staff in <a href="staff.html">HR \u2192 Staff</a> first.</td></tr>',o&&(o.textContent="\u2014"),n&&(n.textContent="\u2014"),l&&(l.textContent="\u2014"),c&&(c.textContent="\u2014"),b&&(b.textContent="\u2014");return}if(e?.refresh!==!1){const[i]=await Promise.all([tt(t),Dt(t),Lt(t,{force:!0})]);O=i,At()}const M=paidByStaffInRange(O);let y=0,R=0,Y=0,J=0,E=0;const G=x.map(i=>{const $=M.get(i.id)||0,w=getStaffSalaryMonthContext(i,$,t,yt(i.id),vt(i.id)),L=w.balance?.pay;y+=w.payable,R+=$,Y+=w.pending,J+=L?.lopAmount||0,E+=L?.overDutyAmount||0;const st=w.advance>.009?`<span class="muted">Advance ${formatCurrency(w.advance)}</span>`:formatCurrency(w.pending),v=escapeHtml(i.name),U=escapeHtml(i.role_display??"\u2014"),gt=Number(L?.suggestedLopAmount??L?.lopAmount)||0,Ot=L?.lossOfPayEnabled?L.lopExcluded?`<span class="salary-lop-excluded">Excluded</span> <span class="muted">${escapeHtml(formatCurrency(gt))}</span>`:L.lopAmount>0?escapeHtml(formatCurrency(L.lopAmount)):"\u2014":"Off",Jt=Ct(i.id,L),Qt=L?.overDutyEnabled?formatCurrency(L.overDutyAmount):"Off";return`
          <tr data-staff-id="${escapeHtml(i.id)}" tabindex="0" role="button" aria-label="View ${v} salary details">
            <td>${v}</td>
            <td>${U}</td>
            <td class="num">${formatCurrency(w.payable)}</td>
            <td class="num salary-col-lop${L?.lopAmount>0?" salary-money-deduct":""}"><div class="salary-lop-cell">${Ot}${Jt}</div></td>
            <td class="num salary-col-od${L?.overDutyAmount>0?" salary-money-earn":""}">${Qt}</td>
            <td class="num">${formatCurrency($)}</td>
            <td class="num">${st}</td>
            <td><span class="salary-status ${w.className}">${escapeHtml(w.label)}</span></td>
            <td class="table-actions">
              <button type="button" class="button-secondary button-small salary-view-btn" data-staff-id="${escapeHtml(i.id)}">Details</button>
              <button type="button" class="button-secondary button-small salary-slip-btn" data-staff-id="${escapeHtml(i.id)}">Slip</button>
              <button type="button" class="button-secondary button-small add-payment-btn" data-staff-id="${escapeHtml(i.id)}">Pay</button>
            </td>
          </tr>
        `});if(o&&(o.textContent=formatCurrency(y)),n&&(n.textContent=formatCurrency(R)),l&&(l.textContent=formatCurrency(Y)),c&&(c.textContent=formatCurrency(J)),b&&(b.textContent=formatCurrency(E)),p){const i=D&&PayrollRules.rulesAffectPay(D)?PayrollRules.policySummary(D):null,$=[H,i?.rate].filter(Boolean).join(" ");p.textContent=$,p.classList.toggle("hidden",!$)}const I=document.getElementById("salary-kpi-note");I&&(I.classList.add("hidden"),I.textContent=""),a.innerHTML=G.join(""),a.querySelectorAll("tr[data-staff-id]").forEach(i=>{const $=i.getAttribute("data-staff-id");i.addEventListener("click",w=>{w.target.closest("button")||(mt($),a.querySelectorAll("tr.is-selected").forEach(L=>L.classList.remove("is-selected")),i.classList.add("is-selected"))}),i.addEventListener("keydown",w=>{(w.key==="Enter"||w.key===" ")&&(w.preventDefault(),mt($))})}),a.querySelectorAll(".salary-view-btn").forEach(i=>{i.addEventListener("click",$=>{$.stopPropagation(),mt(i.getAttribute("data-staff-id"))})}),a.querySelectorAll(".salary-slip-btn").forEach(i=>{i.addEventListener("click",async $=>{if($.stopPropagation(),i.disabled)return;const w=i.getAttribute("data-staff-id"),L=x.find(v=>v.id===w);if(!L)return;const st=paymentsForEmployee(O,w);try{await runSalarySlipPrint(L,st,t)}catch(v){AppError.report(v,{context:"printSalarySlipQuick"}),AppError.showToast(AppError.getUserMessage(v)||"Could not open the print dialog.","error")}})}),a.querySelectorAll(".salary-lop-toggle").forEach(i=>{i.addEventListener("click",$=>{$.stopPropagation();const w=i.getAttribute("data-staff-id"),L=i.getAttribute("data-exclude")==="1";xt(w,t,L,i.getAttribute("data-amount"))})}),a.querySelectorAll(".add-payment-btn").forEach(i=>{i.addEventListener("click",$=>{if($.stopPropagation(),i.disabled)return;const w=i.getAttribute("data-staff-id");kt(w)})}),N&&Ht(N,t),et()}function kt(t,e={}){const a=e.salaryMonth||T();F&&F.getAttribute("aria-hidden")==="false"&&N===t||mt(t),A&&(A.value=t),S&&(S.value=suggestPaymentDate(a)),P&&(P.value="");const n=document.getElementById("payment-note");n&&(n.value=""),f?.classList.add("hidden"),h?.classList.add("hidden"),wt(!0),pt(),et().then(()=>Bt()),requestAnimationFrame(()=>{P?.focus(),u?.scrollIntoView({block:"nearest"})})}async function Nt(t){const e=document.getElementById("salary-payments-body");if(!e)return;const a=await tt(t);if(!a.length){e.innerHTML=`<tr><td colspan="5" class="muted">No payments for ${escapeHtml(formatMonthLabel(t))} salary.</td></tr>`;return}const o=await jt(a.map(n=>n.employee_id));e.innerHTML=a.map(n=>{const l=o.get(n.employee_id),c=escapeHtml(StaffEmployees.displayName(l)),b=n.employee_id,g=l?"":' disabled title="Staff record not found"';return`
          <tr>
            <td>${escapeHtml(formatDisplayDate(n.date))}</td>
            <td>${c}</td>
            <td class="num">${formatCurrency(n.amount)}</td>
            <td>${escapeHtml(n.note??"\u2014")}</td>
            <td class="table-actions">
              <button type="button" class="button-secondary button-small history-slip-btn" data-staff-id="${escapeHtml(b)}"${g}>Slip</button>
              ${salaryDeleteButtonHtml(n,l,r)}
            </td>
          </tr>
        `}).join(""),e.querySelectorAll(".history-slip-btn").forEach(n=>{n.addEventListener("click",async()=>{const l=n.getAttribute("data-staff-id"),c=o.get(l);if(!c)return;const b=await Tt(t),g=paymentsForEmployee(b,l);try{await runSalarySlipPrint(c,g,t)}catch(p){AppError.report(p,{context:"printHistorySlip"}),AppError.showToast(AppError.getUserMessage(p)||"Could not open the print dialog.","error")}})})}async function Tt(t){return tt(t)}let at=null,lt=[];async function St(t){const e=document.getElementById("short-excess-body"),a=document.getElementById("short-excess-month"),o=document.getElementById("short-excess-detail");if(!e||!t||typeof AttendantShort>"u"||(a&&(a.textContent=formatMonthLabel(t)),at===t))return;at=t,o&&(o.hidden=!0),e.innerHTML='<tr><td colspan="8" class="muted">Loading\u2026</td></tr>';const[n,l]=t.split("-").map(Number),{start:c,end:b}=getMonthRange(n,l-1);let g,p;try{[g,p]=await Promise.all([AttendantShort.load(c,b),tt(t)])}catch(y){at=null,e.innerHTML=`<tr><td colspan="8" class="error">${AttendantShort.reportError(y,"salaryShortExcess")}</td></tr>`;return}if(at!==t)return;const D=`Cash short deduction ${formatMonthLabel(t)}`,M=new Set((p??[]).filter(y=>String(y.note||"").startsWith(D)).map(y=>y.employee_id));if(lt=AttendantShort.summarise(g),!lt.length){e.innerHTML='<tr><td colspan="8" class="muted">No shift handovers recorded this month.</td></tr>';return}e.innerHTML=lt.map(y=>{const R=r&&y.net<-AttendantShort.EPSILON&&!M.has(y.employee_id);return`<tr>
          <td>${escapeHtml(y.name)}${y.unpriced?` <small class="muted">(${y.unpriced} without rate)</small>`:""}</td>
          <td class="num">${y.shifts}</td>
          <td class="num">${formatCurrency(y.expected)}</td>
          <td class="num">${formatCurrency(y.handed_over)}</td>
          <td class="num ${y.short?"stat-negative":""}">${formatCurrency(y.short)}</td>
          <td class="num ${y.excess?"stat-positive":""}">${formatCurrency(y.excess)}</td>
          <td class="num ${AttendantShort.toneClass(y.net)}"><strong>${AttendantShort.signed(y.net)}</strong></td>
          <td class="table-actions">
            ${M.has(y.employee_id)?'<span class="muted">Deducted</span>':""}
            <button type="button" class="button-secondary button-small" data-short-detail="${escapeHtml(y.employee_id)}">Shifts</button>
            ${R?`<button type="button" class="button-secondary button-small" data-short-deduct="${escapeHtml(y.employee_id)}">Deduct</button>`:""}
          </td>
        </tr>`}).join("")}async function Kt(t){const e=lt.find(g=>g.employee_id===t),a=T();if(!e||!r||!a)return;const o=Math.round(Math.abs(e.net)*100)/100,n=formatMonthLabel(a);if(!await AppDialog.confirm(`Record ${formatCurrency(o)} cash short as a deduction from ${e.name}'s ${n} salary? It is saved as a salary payment with a note, so it reduces the remaining salary and shows on the slip.`,{title:"Deduct cash short",confirmLabel:"Record deduction"}))return;const c=getLocalDateString(),{error:b}=await window.supabaseClient.rpc("record_salary_payment",{p_employee_id:t,p_date:c,p_salary_month:normalizeSalaryMonth(a),p_amount:o,p_note:`Cash short deduction ${n}`,p_allow_overpay:!1,p_request_id:formRequestId(null,["short-deduct",t,a,o])});if(b){AppError.report(b,{context:"salaryShortDeduct"}),AppError.showToast(AppError.getUserMessage(b),"error");return}AppError.showToast("Deduction recorded.","success"),at=null,CacheInvalidation.invalidate("operational"),await nt(),await St(a)}document.getElementById("short-excess-body")?.addEventListener("click",t=>{const e=t.target,a=e.closest("[data-short-deduct]")?.getAttribute("data-short-deduct");if(a){Kt(a);return}const o=e.closest("[data-short-detail]")?.getAttribute("data-short-detail"),n=document.getElementById("short-excess-detail"),l=lt.find(c=>c.employee_id===o);!l||!n||(n.innerHTML=`<h3 class="dashboard-subtitle">${escapeHtml(l.name)} \xB7 shifts</h3>${AttendantShort.shiftRowsHtml(l.rows)}`,n.hidden=!1,n.scrollIntoView({behavior:"smooth",block:"nearest"}))});async function nt(){await It(),Yt(A);const t=T(),e=_t();t&&(await ht(t),await Nt(e))}u&&u.addEventListener("submit",async t=>{t.preventDefault();const e=u.querySelector('button[type="submit"]');e&&(e.disabled=!0,e.textContent="Saving\u2026"),f?.classList.add("hidden"),h?.classList.add("hidden");const a=A?.value;let o=S?.value;const n=Number(P?.value||0),l=document.getElementById("payment-note")?.value?.trim()||null,c=ut(),b=normalizeSalaryMonth(c||o?.slice(0,7)),g=()=>{e&&(e.disabled=!1,e.textContent="Save payment")},p=(v,U)=>{g(),AppError.showSaveError(v,{target:h,field:U,form:u})};if(!a){p("Select a staff member.",A);return}if(!o){p("Payment date is required.",S);return}if(o>getLocalDateString()){p("Payment date cannot be in the future.",S);return}if(n<=0){p("Amount must be greater than 0.",P);return}if(!b){p("Select the salary month this payment applies to.",document.getElementById("payment-month-value"));return}const D=await Pt(c),M=await $t(a,c),y=getStaffBalanceForMonth(a,D,x,c,M,await Et(a,c)),R=await d(o);if(R){const v=getLocalDateString(),U=y&&y.pending>.009&&n<=y.pending+.009,gt=o===v?R:await d(v);if(U&&o!==v&&!gt){if(!await AppDialog.confirm(`${m(R,o)} Record ${formatCurrency(n)} on ${formatDisplayDate(v)} instead? The salary month stays ${formatMonthLabel(c)}.`,{title:"Record payment",confirmLabel:"Record on today"})){g();return}o=v,S&&(S.value=v)}else{p(U?`${m(R,o)} Today is locked too, so record this salary on the next open day.`:`${m(R,o)} Remaining salary can be recorded on an open day. This day stays locked.`,S);return}}let Y=!1;if(y&&y.salary>0&&n>y.pending+.009){if(!r){p(y.pending<=.009?`Net salary for ${formatMonthLabel(c)} is already settled. Only an admin can record more than the remaining salary.`:`Amount exceeds the remaining salary (${formatCurrency(y.pending)}). Only an admin can record more than that.`,P);return}const v=roundMoney(n-y.pending),U=y.pending<=.009?`Net salary for ${formatMonthLabel(c)} is already settled. Record ${formatCurrency(n)} as advance?`:`Amount exceeds remaining balance (${formatCurrency(y.pending)}). This will overpay by ${formatCurrency(v)}. Continue?`;if(!await AppDialog.confirm(U,{title:"Record payment",confirmLabel:"Record"})){g();return}Y=!0}const J=formRequestId(u,[a,o,b,n,l]),E=v=>window.supabaseClient.rpc("record_salary_payment",{p_employee_id:a,p_date:o,p_salary_month:b,p_amount:n,p_note:l,p_allow_overpay:v,p_request_id:J});let{error:G}=await E(Y);if(G?.hint==="salary_overpay"){let v=null;try{v=Number(JSON.parse(G.details||"{}").pending)}catch{v=null}if(!r){p(Number.isFinite(v)?`Remaining salary for ${formatMonthLabel(c)} is now ${formatCurrency(v)} (another payment was recorded). Only an admin can record more than that.`:`This amount exceeds the remaining salary for ${formatMonthLabel(c)}. Only an admin can record more than that.`,P),await nt();return}const U=Number.isFinite(v)?`Remaining salary for ${formatMonthLabel(c)} is now ${formatCurrency(v)} (another payment was recorded). Record ${formatCurrency(n)} anyway?`:`This amount exceeds the remaining salary for ${formatMonthLabel(c)}. Record it anyway?`;if(!await AppDialog.confirm(U,{title:"Record payment",confirmLabel:"Record anyway"})){g(),await nt();return}({error:G}=await E(!0))}if(G){g(),AppError.handle(G,{target:h,form:u});return}clearFormRequestId(u),g();const I=o,i=a;finishRecordFormSave(u,{date:I},{date:RECORD_DATE_KEYS.salaryPayment}),pt();const $=x.find(v=>v.id===i)?.name||"staff",w=y?roundMoney((y.pending||0)-n):null,L=formatRecordedBalance({amount:n,person:$,remaining:w,direction:"for",surplus:"advance"});f&&(f.textContent=L,f.classList.remove("hidden")),AppError.showToast(L,"success");const st=[formatDisplayDate(I),formatCurrency(n)];highlightSavedEntry(document.getElementById("salary-payments-body"),[...st,$]),highlightSavedEntry(document.getElementById("salary-detail-payments-body"),st),await nt(),A&&i&&x.some(v=>v.id===i)&&(A.value=i),q?.markClean(),et(),typeof AppCache<"u"&&AppCache&&CacheInvalidation.invalidate("operational")}),A?.addEventListener("change",et),k?.addEventListener("click",Bt);async function zt(){const t=ut();if(S&&t){let e=suggestPaymentDate(t);if(await d(e)){const a=getLocalDateString();await d(a)||(e=a)}S.value=e}et()}function Wt(t,e,a){if(!t||!e)return;const o=async()=>{const n=readMonthYearValue(t,e);n&&await a(n)};t.addEventListener("change",o),e.addEventListener("change",o)}Wt(C,B,async t=>{pt(),await zt(),await ht(t),await Nt(t),at=null,location.hash==="#short-excess"&&await St(t)});const Ft=document.getElementById("salary-download-csv");Ft&&Ft.addEventListener("click",async()=>{const t=T();if(!t)return;await It();const e=V===t&&bt===salaryMonthKey(t),[a]=await Promise.all([tt(t),e?Promise.resolve():Dt(t),e?Promise.resolve():Lt(t)]);e||At();const o=paidByStaffInRange(a),n=["Name","Role","Payable (\u20B9)","Loss of pay (\u20B9)","Loss of pay days","Loss of pay excluded","Over duty (\u20B9)","Over duty days","Paid this month (\u20B9)","Remaining (\u20B9)","Status"],l=x.map(p=>{const D=o.get(p.id)||0,M=getStaffSalaryMonthContext(p,D,t,yt(p.id),vt(p.id)),y=M.balance?.pay,R=M.advance>.009?`Advance ${M.advance}`:String(M.pending);return[String(p.name??"").replace(/"/g,'""'),String(p.role_display??"").replace(/"/g,'""'),String(M.payable),String(y?.lopAmount??0),String(y?.lopDays??0),y?.lopExcluded?"Yes":"No",String(y?.overDutyAmount??0),String(y?.overDutyDays??0),String(D),R,M.label]}),c=[n.join(","),...l.map(p=>p.map(D=>`"${D}"`).join(","))].join(`
`),b=new Blob(["\uFEFF"+c],{type:"text/csv;charset=utf-8"}),g=document.createElement("a");g.href=URL.createObjectURL(b),g.download=`salary-summary-${t}.csv`,g.click(),URL.revokeObjectURL(g.href)}),it?.addEventListener("click",ft),ct?.addEventListener("click",ft),dt?.addEventListener("click",ft),W?.addEventListener("click",()=>{N&&kt(N)}),Rt(document.getElementById("salary-payments-body")),Rt(document.getElementById("salary-detail-payments-body")),await nt(),u&&typeof bindUnsavedDraft=="function"&&(q=bindUnsavedDraft({key:"salary.payment",root:u,capture:()=>omitDraftFields(captureDomDraftFields(u),["date"]),skipTarget:t=>t?.name==="date"}),q.adoptServerState(),q.restore()&&(et(),AppError.showToast("Restored an unsaved salary payment from this device.","info")))});
