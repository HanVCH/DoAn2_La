import { financeCycle, isFinanceDate, localFinanceDate } from './transaction-policy.mjs';
import { element, financeCategoryIcon, financeDate, financePreferences, financeRequest, onFinanceSession, vnd } from './finance-api.js';
import { renderCashflow } from './cashflow-chart.js';
import { renderGoals } from './goals-ui.js';
import { renderSpendingReport } from './report-charts.js';
import { debtLabels, methodLabels, renderAllocation } from './wallet-ui.js';
import { fieldValue, setFieldValue } from './finance-fields.js';

const mode = document.querySelector('[data-finance-summary]').dataset.financeSummary;
const status = document.querySelector('[data-finance-status]');
const month = document.querySelector('#report-month');
const year = document.querySelector('#report-year');
const reportWallet=document.querySelector('#report-wallet'),reportMethod=document.querySelector('#report-method');
const reportData = document.querySelector('#report-data');
const retry = document.querySelector('#report-retry');
const items = document.querySelector('[data-finance-items]');
let requestVersion = 0;
let hasChosenPeriod = false;
const periodDialog = document.querySelector('#overview-period-dialog');
const periodForm = document.querySelector('#overview-period-form');
const fromInput = document.querySelector('#overview-from');
const toInput = document.querySelector('#overview-to');
const preset = document.querySelector('#overview-period-preset');
const periodError = document.querySelector('#overview-period-error');
const initialParams = new URLSearchParams(location.search);
const requestedMonth = initialParams.get('month');
if (mode==='reports' && requestedMonth && isFinanceDate(requestedMonth+'-01')) {
  [year.value,month.value]=requestedMonth.split('-');
  hasChosenPeriod=true;
}
let overviewRange = mode==='overview' && isFinanceDate(initialParams.get('from')) && isFinanceDate(initialParams.get('to'))
  ? {from:initialParams.get('from'),to:initialParams.get('to')} : null;

function line(label,value,icon) {
  const item = element('li');
  const title = element('span',label,icon ? 'finance-icon-label' : undefined);
  if (icon) title.prepend(icon);
  item.append(title,element('strong',value));
  return item;
}
function budgetLines(budgets) {
  const {available,spent,remaining} = budgets.totals;
  return [
    line('Tổng hạn mức',vnd(available)),
    line('Đã chi trong ngân sách',vnd(spent)),
    line('Ngân sách còn lại',vnd(remaining)),
    ...budgets.overBudget.map(item=>line(item.category,'Vượt '+vnd(item.overage))),
  ];
}
function overview(data) {
  const hasLedger = data.wallets.length>0 || data.recent.length>0 || data.walletTotals.debt!=='0';
  const income = BigInt(data.totals.income), expense = BigInt(data.totals.expense);
  const netFlow = income - expense;
  const netNote = netFlow>0n ? 'Có dư trong kỳ'
    : netFlow<0n ? 'Chi nhiều hơn thu trong kỳ'
    : income===0n ? 'Chưa có thu chi trong kỳ' : 'Thu chi cân bằng trong kỳ';
  const values = [data.balance,income,expense,netFlow];
  const debtNote=`Đã trừ dư nợ ${vnd(data.walletTotals.debt)}`;
  const notes = [data.cycle.custom ? `${financeDate(data.cycle.through)} · ${debtNote}` : debtNote,'Trong khoảng đã chọn','Trong khoảng đã chọn',netNote];
  document.querySelector('#overview-period').textContent = `${financeDate(data.cycle.from)} – ${financeDate(data.cycle.through)}`;
  document.querySelectorAll('#finance-stats .stat-card').forEach((card,index)=>{
    const value = card.querySelector('.stat-value');
    const isNetFlow = index===3;
    const prefix = isNetFlow && netFlow>0n ? '+' : '';
    value.textContent = hasLedger ? prefix+vnd(values[index]) : '—';
    if (isNetFlow) card.dataset.netFlow = netFlow>0n ? 'surplus' : netFlow<0n ? 'deficit' : 'balanced';
    value.removeAttribute('aria-label');
    card.querySelector('.stat-note').textContent = hasLedger ? notes[index] : 'Chưa có dữ liệu để hiển thị';
  });
  const recent = document.querySelector('.recent-panel .empty-state, #finance-recent');
  if (recent && (data.recent.length || recent.id)) {
    const list = element('ul',undefined,'finance-list finance-summary');
    list.id = 'finance-recent';
    for (const tx of data.recent) {
      list.append(line(`${tx.note || tx.category} · ${financeDate(tx.date)}`,`${tx.kind==='income'?'+':'−'}${vnd(tx.amount)}`,financeCategoryIcon(tx.categoryIcon,tx.kind,tx.category,tx.categoryColor)));
    }
    if (!data.recent.length) list.append(line('Chưa có giao dịch',''));
    recent.replaceWith(list);
  }
  const budgetItems = document.querySelector('#dashboard-budget-items');
  const hasBudgets = data.budgets.items.length>0;
  budgetItems.replaceChildren(...(hasBudgets ? budgetLines(data.budgets) : []));
  budgetItems.hidden = !hasBudgets;
  document.querySelector('#dashboard-budget-empty').hidden = hasBudgets;
  document.querySelector('#dashboard-budget-period').textContent = `${financeDate(data.budgets.month)} · Số tiền còn lại trong hạn mức chi`;
  renderCashflow(data.cycle,data.daily);
  const goals = document.querySelector('#dashboard-goals');
  renderGoals(goals,data.goals);
  goals.hidden = !data.goals.length;
  document.querySelector('#dashboard-goals-empty').hidden = Boolean(data.goals.length);
}

async function load() {
  if (month && !hasChosenPeriod) {
    const [yy,mm] = financeCycle(undefined,financePreferences().cycleStartDay).month.split('-');
    year.value = yy;
    month.value = mm;
  }
  if (year && (!year.value || !year.validity.valid)) return;
  const version = ++requestVersion;
  status.hidden = false;
  status.textContent = 'Đang tải số liệu…';
  if (reportData) {
    reportData.hidden = true;
    retry.hidden = true;
  }
  try {
    const url = mode==='reports' ? '/api/reports?'+new URLSearchParams({month:`${Number(year.value)}-${month.value}`,walletId:reportWallet.value,paymentMethod:reportMethod.value})
      : '/api/finance/summary'+(overviewRange ? '?'+new URLSearchParams(overviewRange) : '');
    const data = await financeRequest(url);
    if (version!==requestVersion) return;
    renderAllocation(document.querySelector('[data-asset-allocation]'),data.assetAllocation);
    if (mode==='overview') overview(data);
    if (mode==='reports') {
      const { income,expense } = data.totals;
      const walletId=reportWallet.value;
      reportWallet.replaceChildren(new Option('Tất cả ví',''),...data.wallets.map(wallet=>new Option(wallet.name,wallet.id)));reportWallet.value=walletId;
      const payments=new Map(data.paymentComparison.map(row=>[row.paymentMethod,row]));
      document.querySelector('#report-payment-items').replaceChildren(...Object.entries(methodLabels).filter(([key])=>!reportMethod.value||reportMethod.value===key).map(([key,label])=>line(label,`Thu ${vnd(payments.get(key)?.income||'0')} · Chi ${vnd(payments.get(key)?.expense||'0')}`)));
      document.querySelector('#report-daily-items').replaceChildren(...(data.daily.length?data.daily.map(row=>line(financeDate(row.date),`Thu ${vnd(row.income)} · Chi ${vnd(row.expense)}`)):[line('Chưa có dữ liệu','')]));
      document.querySelector('#report-year-title').textContent=`Thu chi năm ${data.month.slice(0,4)} theo tháng lịch`;
      const yearTotals=data.yearly.reduce((total,row)=>({income:total.income+BigInt(row.income),expense:total.expense+BigInt(row.expense)}),{income:0n,expense:0n});
      document.querySelector('#report-yearly-items').replaceChildren(line('Cả năm',`Thu ${vnd(yearTotals.income)} · Chi ${vnd(yearTotals.expense)}`),...data.yearly.map(row=>line(financeDate(row.month),`Thu ${vnd(row.income)} · Chi ${vnd(row.expense)}`)));
      const history=data.balanceHistory;
      document.querySelector('#report-balance').hidden=!history;
      if(history)document.querySelector('#report-balance-items').replaceChildren(line('Đầu kỳ',vnd(history.opening)),...history.daily.map(row=>line(financeDate(row.date),vnd(row.balance))),line('Cuối kỳ',vnd(history.closing)));
      document.querySelector('#report-transfer-items').replaceChildren(...(data.transfers.items.length?data.transfers.items.map(row=>line(`${financeDate(row.date)} · ${row.source} → ${row.destination}${row.note?' · '+row.note:''}`,vnd(row.amount))):[line('Chưa có chuyển tiền nội bộ','')]));
      items.replaceChildren(line('Tổng thu',vnd(income)),line('Tổng chi',vnd(expense)),line('Thu trừ chi',vnd(BigInt(income)-BigInt(expense))));
      renderSpendingReport(expense,data.report);
      document.querySelector('#report-range').textContent = `${financeDate(data.cycle.from)} – ${financeDate(data.cycle.to)}`;
      document.querySelector('#report-budget-period').textContent = financeDate(data.budgets.month);
      const recordedMonths = data.periods ?? [];
      document.querySelector('#report-recorded-months').hidden = !recordedMonths.length;
      document.querySelector('#finance-periods').replaceChildren(...recordedMonths.map(item=>
        line(financeDate(item.month),`Thu ${vnd(item.income)} · Chi ${vnd(item.expense)}`),
      ));
      document.querySelector('#report-budget').hidden = !data.budgets.items.length;
      document.querySelector('#report-budget-items').replaceChildren(...budgetLines(data.budgets));
      const balances = data.walletTotals;
      document.querySelector('#report-wallets').hidden = !data.wallets.length && balances.debt==='0' && data.debtBreakdown.receivable==='0';
      document.querySelector('#report-wallet-items').replaceChildren(
        line('Tiền trong các ví',vnd(balances.assets)),line('Dư nợ',vnd(balances.debt)),
        ...Object.entries(debtLabels).filter(([key])=>data.debtBreakdown[key]!=='0').map(([key,label])=>line(label,vnd(data.debtBreakdown[key]))),
        line('Tổng số dư',vnd(balances.net)),
      );
      reportData.hidden = false;
    }
    status.hidden = true;
  } catch (error) {
    if (version!==requestVersion) return;
    status.textContent = error.message || 'Chưa thể tải số liệu.';
    if (retry) retry.hidden = false;
  }
}
if (month) {
  reportWallet.addEventListener('change',load);reportMethod.addEventListener('change',load);
  month.addEventListener('change',()=>{hasChosenPeriod=true;load();});
  year.addEventListener('change',()=>{if (year.reportValidity()) {hasChosenPeriod=true;load();}});
  retry.addEventListener('click',load);
}
if (periodDialog) {
  function currentRange() { const cycle=financeCycle(undefined,financePreferences().cycleStartDay); return {from:cycle.from,to:cycle.through}; }
  function fillRange(range) { setFieldValue(fromInput,range.from);setFieldValue(toInput,range.to);periodError.hidden=true; }
  function saveRange(range) {
    overviewRange=range;
    const url=new URL(location.href);
    for (const key of ['from','to']) { if(range)url.searchParams.set(key,range[key]);else url.searchParams.delete(key); }
    history.replaceState(null,'',url.pathname+url.search+url.hash);
    periodDialog.close();load();
  }
  document.querySelector('#overview-period-toggle').addEventListener('click',()=>{
    fillRange(overviewRange || currentRange());preset.value=overviewRange ? 'custom' : 'current';periodDialog.showModal();
  });
  document.querySelector('#overview-period-close').addEventListener('click',()=>periodDialog.close());
  document.querySelector('#overview-period-current').addEventListener('click',()=>saveRange(null));
  preset.addEventListener('change',()=>{
    if(preset.value==='custom')return;
    const today=localFinanceDate();let from=today;
    if(preset.value==='current'){fillRange(currentRange());return;}
    if(preset.value==='month')from=today.slice(0,7)+'-01';
    if(preset.value==='year')from=today.slice(0,4)+'-01-01';
    if(['7','30'].includes(preset.value))from=new Date(Date.parse(today)-(Number(preset.value)-1)*86400000).toISOString().slice(0,10);
    fillRange({from,to:today});
  });
  for(const input of [fromInput,toInput])input.addEventListener('input',()=>{preset.value='custom';periodError.hidden=true;});
  periodForm.addEventListener('submit',event=>{
    event.preventDefault();
    if(!periodForm.reportValidity())return;
    const from=fieldValue(fromInput),to=fieldValue(toInput);
    const days=(Date.parse(to)-Date.parse(from))/86400000+1;
    if(from>to || days>3660){periodError.textContent=from>to ? 'Từ ngày không được sau đến ngày.' : 'Vui lòng chọn khoảng thời gian tối đa 3660 ngày.';periodError.hidden=false;return;}
    saveRange(preset.value==='current' ? null : {from,to});
  });
}
onFinanceSession(load);
const dueReminder=document.querySelector('#overview-due-reminder');
if (dueReminder) onFinanceSession(async()=>{
  try {
    const {overdue,soon}=await financeRequest('/api/obligations/reminders');
    if (document.body.dataset.sessionState!=='ready') return;
    const labels=[];
    if (overdue) labels.push(`${overdue} khoản quá hạn`);
    if (soon) labels.push(`${soon} khoản đến hạn trong 7 ngày`);
    dueReminder.querySelector('span').textContent=labels.join(' · ');
    dueReminder.hidden=!labels.length;
  } catch {
    dueReminder.hidden=true;
  }
});
