// ===== MOBILE ANALYSIS =====
// Only the frame is the phone's. The blocks have the ids that _drawAnalysis
// (analysis.js) fills on the desktop too, so both show the same numbers.
function M_renderAnalysis() {
  document.getElementById('screen-analysis').innerHTML = `
    ${M_topbar(SCREEN_NAMES.analysis)}
    <div id="mAnPeriod" class="m-period"></div>
    <div id="analysisExcludeBanner"></div>
    <div class="m-stat-grid" id="pnlStats"></div>

    ${M_sectionHead('הוצאות לפי קטגוריה', '<button type="button" class="card-link" onclick="openAnalysisExcludeModal()">נטרול קטגוריות</button>')}
    <div class="m-card">
      <div class="donut" id="expenseRing"><canvas id="expensePieChart"></canvas><div class="donut-mid"><span>סך הכול</span><strong id="expenseRingTotal"></strong></div></div>
      <div id="expenseBreakdown"></div>
    </div>

    ${M_sectionHead('הכנסות לפי קטגוריה')}
    <div class="m-card" id="incomeBreakdown"></div>

    ${M_sectionHead('הכנסות מול הוצאות לפי חודש')}
    <div class="m-card m-card-chart"><div class="m-chart-wrap"><canvas id="trendChart"></canvas></div></div>

    ${M_accordion('השוואה לשנה הקודמת', '<div id="yoyTable"></div>')}
    ${M_accordion('תזרים מזומנים', '<div id="cashFlowStatement"></div>')}
    <div id="nonLiquidFlowsCard">${M_accordion('תזרים חיסכון והשקעות', '<div id="nonLiquidFlows"></div>')}</div>
    ${M_accordion('הספקים הגדולים', '<div id="topVendors"></div>')}
    ${M_accordion('שאלות על הנתונים', `
      <div id="chatMessages" class="chat-messages"></div>
      <form class="chat-input-row" onsubmit="event.preventDefault();sendChat()">
        <input id="chatInput" placeholder="מה לבדוק?" aria-label="שאלה על הנתונים" autocomplete="off">
        <button class="btn-primary">שליחה</button>
      </form>
      <label class="chat-deep"><input type="checkbox" onchange="toggleChatDeep(this)" ${_chatDeepMode ? 'checked' : ''}> ניתוח מעמיק, על שנתיים אחורה</label>`)}
  `
  M_renderPeriodBar('mAnPeriod', () => _drawAnalysis())
  _drawAnalysis()
  _renderChat()
  M_repaintSync()
}

function M_accordion(title, innerHTML) {
  return `<details class="m-acc">
    <summary class="m-acc-summary">${title}<span class="m-acc-chev">›</span></summary>
    <div class="m-acc-body">${innerHTML}</div>
  </details>`
}
