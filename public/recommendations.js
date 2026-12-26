recommendationsPage = async function () {
  shell(`<h1 class="page-title">AI Recommendations</h1><p class="page-description">Suggestions ranked from your own recorded footprint and component usage.</p><div class="content-card" id="recommendation-panel"><div class="empty">Reviewing your recent entries…</div></div>`);
  const panel = document.getElementById('recommendation-panel');
  try {
    const data = await request('/api/recommendations');
    if (active !== 'Recommendations') return;
    if (!data.recommendations.length) {
      panel.innerHTML = `<div class="empty">${esc(data.message)}</div><div class="quick"><span class="quick-icon">＋</span><div><strong>Start with a component entry</strong><small>Log appliance power and daily use to get tailored suggestions.</small></div><button id="recommendation-add">Add →</button></div>`;
      document.getElementById('recommendation-add').onclick = () => navigate('Calculate Carbon Footprint');
      return;
    }
    panel.innerHTML = `<div class="notice">${esc(data.message)}</div><div class="history-list">${data.recommendations.map((item, index) => `<article class="history-item" style="align-items:flex-start"><span class="avatar" style="width:31px;height:31px;flex:0 0 31px">${index + 1}</span><div class="grow"><strong>${esc(item.title)}</strong><small>${esc(item.action)}</small><div class="panel-sub" style="margin-top:9px">${esc(item.details)}</div><div class="panel-sub">${Number(item.totalKg).toFixed(2)} kg CO₂e recorded across this source</div></div><span class="pill">~${Number(item.potentialSavingKg).toFixed(2)} kg scenario</span></article>`).join('')}</div><p class="panel-sub" style="margin:16px 0 0">Estimates are planning scenarios, not guaranteed savings. Component suggestions use your entered wattage and hours; other categories use an illustrative 10% reduction of the latest entry. Each scenario is based on that source’s latest period.</p>`;
  } catch (error) {
    if (active !== 'Recommendations') return;
    panel.innerHTML = `<div class="form-error show">${esc(error.message)}</div>`;
  }
};
