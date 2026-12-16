"use strict";const DC_REGISTER_MONEY_KEYS=["collection","credit_today","expenses_today","night_cash","phone_pay","total_sale","short_previous","short_today"];function dcPrintNum(t){return`<td class="num">${escapeHtml(formatCurrency(t))}</td>`}function getDayClosingStatementAmounts(){const t=dcDom?.dateInput?.value?.trim();if(!t||!dayClosingBreakdown)throw new Error("Load a day closing first.");const e=dayClosingBreakdown,s=parseDayClosingMoneyInput(dcDom.nightCashInput),n=parseDayClosingMoneyInput(dcDom.phonePayInput),r=Number(e.total_sale??0),o=Number(e.collection??0),a=Number(e.short_previous??0),i=Number(e.credit_today??0),c=Number(e.expenses_today??0);return{dateStr:t,dateLabel:formatDisplayDate(t),ref:e.closing_reference||"",remarks:dcDom.remarksInput?.value?.trim()||e.remarks||"",rows:[["Total sale",r],["Collection",o],["Short previous",a],["Night cash",s],["Phone pay",n],["Credit today",i],["Expenses today",c],["Today's short",computeDayClosingShort({totalSale:r,collection:o,shortPrevious:a,nightCash:s,phonePay:n,creditToday:i,expensesToday:c}),!0]]}}function formatRegisterCashStatusText(t){const e=!!t.night_cash_collection_id,s=t.night_cash_collections?.collection_reference;return e?`Collected${s?` (${s})`:""}`:"At pump"}function renderCertifiedStatus(t,e){if(t){const s=formatCertifiedWhen(e);return`<span class="dc-status-stack"><span class="badge badge--success">Certified</span>${s?`<span class="dc-status-ref">${escapeHtml(s)}</span>`:""}</span>`}return'<span class="badge badge--warning">Awaiting</span>'}function buildDayClosingStatementHtml(){const{dateLabel:t,ref:e,remarks:s,rows:n}=getDayClosingStatementAmounts(),r=!!dayClosingBreakdown?.certified,o=certifiedLabel(dayClosingBreakdown),a=`
      <table class="report-table">
        <thead><tr><th>Particulars</th><th class="num">Amount (\u20B9)</th></tr></thead>
        <tbody>
          ${n.map(([i,c,l])=>`<tr${l?' class="report-total-row"':""}><td>${escapeHtml(i)}</td>${dcPrintNum(c)}</tr>`).join("")}
        </tbody>
      </table>
      ${s?`<p class="report-summary-line"><strong>Remarks:</strong> ${escapeHtml(s)}</p>`:""}
      <p class="report-note muted">Formula: (Total sale + Collection + Short previous) \u2212 (Night cash + Phone pay + Credit + Expenses) = Today's short.</p>
      <div class="report-certify">
        <p class="report-certify-statement">I acknowledge that the night cash, PhonePe/UPI, and short on this statement are correct.</p>
        <div class="report-certify-sign">
          <div>
            <div class="line">${r?escapeHtml(o):""}</div>
            <div class="cap">Dealer / Admin</div>
          </div>
          <div>
            <div class="line"></div>
            <div class="cap">Supervisor</div>
          </div>
        </div>
      </div>`;return PrintUtils.wrapReportPrintSheet("Day closing statement",[`Date: ${escapeHtml(t)}`,e?`Reference: <strong>${escapeHtml(e)}</strong>`:""],a,t)}function buildDayClosingRegisterHtml(){if(!dcRegisterPrintRows?.length||!dcRegisterPrintRange)throw new Error("Load the register for a date range first.");const{start:t,end:e,status:s}=dcRegisterPrintRange,n=s==="pending"?"at pump only":s==="collected"?"collected only":"all",r=`${formatDisplayDate(t)} \u2013 ${formatDisplayDate(e)} (${n})`,o=`
      <table class="report-table report-table-compact">
        <thead>
          <tr>
            <th>Date</th><th>Ref</th>
            <th class="num">Collection</th><th class="num">Credit</th><th class="num">Expenses</th>
            <th class="num">Night cash</th><th class="num">Phone pay</th>
            <th class="num">Total sale</th><th class="num">Short prev</th><th class="num">Short</th>
            <th>Status</th><th>Certified</th><th>Remarks</th>
          </tr>
        </thead>
        <tbody>
          ${dcRegisterPrintRows.map(a=>`<tr>
                <td>${escapeHtml(formatDisplayDate(a.date))}</td>
                <td>${escapeHtml(a.closing_reference??"\u2014")}</td>
                ${DC_REGISTER_MONEY_KEYS.map(i=>dcPrintNum(a[i])).join("")}
                <td>${escapeHtml(formatRegisterCashStatusText(a))}</td>
                <td>${escapeHtml(a.certified?"Certified":"Awaiting")}</td>
                <td>${escapeHtml(a.remarks??"\u2014")}</td>
              </tr>`).join("")}
        </tbody>
      </table>
      <p class="report-note muted">${dcRegisterPrintRows.length} closing statement(s).</p>`;return PrintUtils.wrapReportPrintSheet("Day closing register",[escapeHtml(r)],o,r)}async function runDayClosingPrint(t,e){await loadPumpSettings();const s=await PrintUtils.getReportPrintCssText();await PrintUtils.printInIframe({title:PrintUtils.buildPrintFilename(...e),bodyHtml:t,cssText:s,bodyClass:"report-print-body",containerClass:"report-print-container",iframeTitle:"Day closing print",imageSelectors:PrintUtils.PRINT_LOGO_IMAGE_SELECTORS})}async function printDayClosingStatement(){try{const t=buildDayClosingStatementHtml();await runDayClosingPrint(t,["day-closing",dcDom?.dateInput?.value?.trim()||"statement"])}catch(t){AppError.handle(t,{target:dcDom?.errorEl})}}async function printDayClosingRegister(){try{const t=buildDayClosingRegisterHtml(),e=dcRegisterPrintRange?.start||"",s=dcRegisterPrintRange?.end||"";await runDayClosingPrint(t,["day-closing-register",e,e!==s?s:null])}catch(t){AppError.report(t,{context:"printDayClosingRegister"});const e=document.getElementById("dc-register-summary");e&&(e.textContent=t?.message||"Print failed.")}}
