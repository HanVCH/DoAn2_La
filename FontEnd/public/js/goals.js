import { goalFundingWalletKinds, isFinanceDate, isVnd, localFinanceDate } from './transaction-policy.mjs';
import { fieldValue, financeForm, setFieldValue, setYearValue } from './finance-fields.js';
import { element, financeDate, financeRequest, notifyFinanceChanged, onFinanceSession, vnd } from './finance-api.js';
import { renderGoals } from './goals-ui.js';
import { methodByKind, methodLabels } from './wallet-ui.js';

const byId = id=>document.getElementById(id);
const dialog = byId('goal-dialog'), form = byId('goal-form');
const details = byId('goal-details'), savings = byId('goal-savings'), deleteText = byId('goal-delete-text');
const status = byId('goals-state'), empty = byId('goals-empty'), retry = byId('goals-retry');
const error = byId('goal-error'), cancel = byId('goal-cancel'), add = byId('goal-add');
const save = form.querySelector('button[type="submit"]');
const {day,month,year,amount,walletId} = form.elements;
const clearDate = byId('goal-date-clear');
const dateHint = byId('goal-date-hint');
const fundingField = byId('goal-funding-field'), fundingMethod = byId('goal-funding-method');
const walletField = byId('goal-wallet-field'), walletSummary = byId('goal-wallet-summary');
const pastDeadlineMessage = 'Ngày dự kiến hoàn thành phải từ hôm nay trở đi.';
const titles = {create:'Tạo hũ chi tiêu',edit:'Sửa hũ chi tiêu',savings:'Thêm tiền vào hũ',withdraw:'Rút tiền về ví',remove:'Xóa hũ chi tiêu'};
let mode, currentId, saving = false, loadId = 0;
let currentSavings = '0';
let savedDueDate = '';
let lastContribution,openVersion=0;
let fundingWallets = [];

function refreshDateFields() {
  const today = localFinanceDate();
  const [currentYear,currentMonth,currentDay] = today.split('-').map(Number);
  const selectedYear = Number(year.value);
  const selectedMonth = Number(month.value);
  const thisYear = selectedYear===currentYear;
  const earliestDay = thisYear && selectedMonth===currentMonth ? currentDay : 1;
  const hasYear = Number.isInteger(selectedYear) && selectedYear>=1000 && selectedYear<=9999;
  const days = hasYear && selectedMonth ? new Date(Date.UTC(selectedYear,selectedMonth,0)).getUTCDate() : 31;
  for (const option of month.options) {
    option.disabled = Boolean(option.value) && option.value!==month.value && thisYear && Number(option.value)<currentMonth;
  }
  for (const option of day.options) {
    const value = Number(option.value);
    option.disabled = value>days || (value>0 && value<earliestDay && option.value!==day.value);
  }
  if (Number(day.value)>days) day.value = '';
  const date = `${selectedYear}-${month.value}-${day.value}`;
  const valid = isFinanceDate(date);
  const keepExpired = valid && date===savedDueDate && date<today;
  year.min = keepExpired ? String(selectedYear) : String(currentYear);
  if (keepExpired) dateHint.textContent = `Hạn đã lưu: ${financeDate(date)} (đã qua).`;
  else if ((valid && date<today) || (hasYear && selectedYear<currentYear)) dateHint.textContent = pastDeadlineMessage;
  else dateHint.textContent = valid ? `Ngày đã chọn: ${financeDate(date)}.` : 'Chọn ngày từ hôm nay trở đi hoặc để trống.';
  clearDate.hidden = !(day.value || month.value || year.value || year.validity.badInput);
}

function setDate(date='') {
  const [yy='',mm='',dd=''] = date.split('-');
  setYearValue(year,yy);
  month.value = mm;
  day.value = dd;
  refreshDateFields();
}

function previewSavings() {
  const value = fieldValue(amount);
  const total = isVnd(value) ? (BigInt(currentSavings)+(mode==='withdraw'?-1n:1n)*BigInt(value)).toString() : null;
  byId('goal-saved-next').textContent = isVnd(total) ? vnd(total) : '—';
}

function walletMethodLabel(kind) {
  return methodLabels[methodByKind[kind]];
}

function renderWalletOptions(wallets,withdrawal=false) {
  walletId.replaceChildren(new Option('Chọn ví',''),...wallets.map(wallet=>{
    const detail = withdrawal ? `${walletMethodLabel(wallet.kind)} · Đã dành` : 'Khả dụng';
    return new Option(`${wallet.name} · ${detail} ${vnd(wallet.amount)}`,wallet.id);
  }));
  if (wallets.length===1) walletId.value = wallets[0].id;
}

function renderFundingWallets() {
  const wallets = fundingWallets.filter(wallet=>wallet.kind===fundingMethod.value);
  renderWalletOptions(wallets);
  walletField.hidden = wallets.length<=1;
  walletSummary.hidden = wallets.length!==1;
  walletSummary.textContent = wallets.length===1 ? `Ví nguồn: ${wallets[0].name} · Khả dụng ${vnd(wallets[0].amount)}` : '';
  save.disabled = saving || !wallets.length;
}

async function loadContributionWallets(goal,withdrawal,version) {
  try {
    const [data,history] = await Promise.all([
      financeRequest('/api/wallets'),
      withdrawal ? financeRequest(`/api/goals/${goal.id}/contributions`) : Promise.resolve(null),
    ]);
    if (version!==openVersion || !dialog.open) return;
    const active = data.items.filter(wallet=>!wallet.archivedAt && wallet.kind!=='credit');
    if (withdrawal) {
      const allocated = new Map(history.allocations.map(row=>[row.walletId,row.amount]));
      const wallets = active.map(wallet=>({...wallet,amount:allocated.get(wallet.id) || '0'})).filter(wallet=>BigInt(wallet.amount)>0n);
      renderWalletOptions(wallets,true);
      save.disabled = !wallets.length;
      if (!wallets.length) {
        error.textContent = 'Hũ chưa có tiền phân bổ từ ví để rút. Các khoản ghi nhận thủ công trước đây không tạo số dư ví.';
        error.hidden = false;
      }
      return;
    }

    fundingWallets = active.filter(wallet=>goalFundingWalletKinds.includes(wallet.kind)).map(wallet=>({...wallet,amount:wallet.availableBalance}));
    const availableKinds = goalFundingWalletKinds.filter(kind=>fundingWallets.some(wallet=>wallet.kind===kind));
    fundingMethod.replaceChildren(new Option('Chọn nguồn tiền',''),...availableKinds.map(kind=>new Option(walletMethodLabel(kind),kind)));
    fundingMethod.disabled = !availableKinds.length;
    if (availableKinds.length===1) fundingMethod.value = availableKinds[0];
    renderFundingWallets();
    if (!availableKinds.length) {
      error.textContent = 'Hãy tạo ví tiền mặt hoặc Ví tài khoản đang hoạt động trước khi thêm tiền vào hũ.';
      error.hidden = false;
    }
  } catch (failure) {
    if (version!==openVersion || !dialog.open) return;
    error.textContent = failure.message;
    error.hidden = false;
  }
}

async function open(action,goal) {
  const version=++openVersion;
  mode = action;
  currentId = goal?.id;
  const editingDetails = action==='create' || action==='edit';
  details.hidden = details.disabled = !editingDetails;
  const contribution=action==='savings'||action==='withdraw';
  savings.hidden = savings.disabled = !contribution;
  deleteText.hidden = action!=='remove';
  if (action==='remove') deleteText.textContent = `Xóa hũ “${goal.name}”? Tiền đã phân bổ sẽ được hoàn lại vào số dư khả dụng của các ví.`;
  for (const field of ['name','targetAmount','note']) setFieldValue(form.elements[field],goal?.[field] ?? '');
  savedDueDate = goal?.dueDate ?? '';
  setDate(savedDueDate);
  save.disabled = contribution;
  if (contribution) {
    amount.value = '';
    currentSavings = goal.savedAmount;
    byId('goal-savings-name').textContent = goal.name;
    byId('goal-saved-current').textContent = vnd(currentSavings);
    previewSavings();
    const withdrawal = action==='withdraw';
    byId('goal-amount-label').textContent = withdrawal ? 'Số tiền rút (VND)' : 'Số tiền thêm (VND)';
    byId('goal-wallet-label').textContent = withdrawal ? 'Ví nhận lại' : 'Ví nguồn';
    fundingWallets = [];
    fundingField.hidden = withdrawal;
    fundingMethod.disabled = true;
    fundingMethod.replaceChildren(new Option('Đang tải ví…',''));
    walletField.hidden = !withdrawal;
    walletSummary.hidden = true;
    walletId.replaceChildren(new Option('Đang tải ví…',''));
  }
  byId('goal-title').textContent = titles[action];
  save.textContent = action==='remove' ? 'Xóa hũ' : action==='savings' ? 'Thêm tiền' : action==='withdraw'?'Rút tiền':'Lưu hũ chi tiêu';
  error.hidden = true;
  dialog.showModal();
  if (action==='remove') cancel.focus();
  if (contribution) await loadContributionWallets(goal,action==='withdraw',version);
}

const actions = Object.fromEntries(['edit','savings','withdraw','remove'].map(action=>[action,goal=>open(action,goal)]));
actions.history=async goal=>{
  const panel=byId('goal-history');byId('goal-history-title').textContent=`Lịch sử đóng góp · ${goal.name}`;byId('goal-history-items').replaceChildren();byId('goal-history-status').textContent='Đang tải…';panel.showModal();
  try {
    const data = await financeRequest(`/api/goals/${goal.id}/contributions`);
    byId('goal-history-items').replaceChildren(...data.items.map(row=>{
      const item = element('li');
      const deposit = row.direction==='deposit';
      const description = [financeDate(row.date),deposit ? 'Đóng góp' : 'Rút về ví',walletMethodLabel(row.walletKind),row.wallet];
      const signedAmount = element('strong',`${deposit ? '+' : '−'}${vnd(row.amount)}`,'goal-history-amount');
      signedAmount.dataset.direction = row.direction;
      item.append(element('span',description.filter(Boolean).join(' · ')),signedAmount);
      return item;
    }));
    byId('goal-history-status').textContent = data.items.length ? '' : 'Chưa có đóng góp từ ví.';
  } catch (failure) {
    byId('goal-history-status').textContent = failure.message;
  }
};
byId('goal-history-close').addEventListener('click',()=>byId('goal-history').close());

async function load() {
  const request = ++loadId;
  status.textContent = 'Đang tải hũ chi tiêu…';
  status.hidden = false;
  empty.hidden = retry.hidden = true;
  try {
    const goals = await financeRequest('/api/goals');
    if (request!==loadId) return;
    renderGoals(byId('goals-items'),goals,actions);
    status.hidden = true;
    empty.hidden = goals.length>0;
  } catch (failure) {
    if (request!==loadId) return;
    status.textContent = failure.message;
    retry.hidden = false;
  }
}

function invalid(field,message) {
  error.textContent = message;
  error.hidden = false;
  form.elements[field].focus();
}

add.addEventListener('click',()=>open('create'));
byId('goal-first').addEventListener('click',()=>open('create'));
retry.addEventListener('click',()=>load());
cancel.addEventListener('click',()=>dialog.close());
dialog.addEventListener('cancel',event=>{if (saving) event.preventDefault();});
day.addEventListener('change',refreshDateFields);
month.addEventListener('change',refreshDateFields);
year.addEventListener('input',refreshDateFields);
clearDate.addEventListener('click',()=>{setDate();day.focus();});
amount.addEventListener('input',previewSavings);
fundingMethod.addEventListener('change',()=>{
  renderFundingWallets();
  error.hidden = true;
});
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if (saving || save.disabled) return;
  const data = Object.fromEntries(financeForm(form));
  if (mode==='create' || mode==='edit') {
    data.name = data.name.trim();
    if (!data.name) return invalid('name','Nhập tên hũ chi tiêu.');
    if (!isVnd(data.targetAmount) || data.targetAmount==='0') return invalid('targetAmount','Nhập số tiền mục tiêu bằng số nguyên VND lớn hơn 0.');
    data.dueDate = null;
    if (data.day || data.month || data.year) {
      const missing = ['day','month','year'].find(part=>!data[part]);
      if (missing) return invalid(missing,'Chọn đủ ngày, tháng và năm hoặc bấm Xóa ngày.');
      data.dueDate = `${Number(data.year)}-${data.month}-${data.day}`;
      if (!isFinanceDate(data.dueDate)) return invalid('day','Ngày dự kiến hoàn thành không hợp lệ.');
      if (data.dueDate!==savedDueDate && data.dueDate<localFinanceDate()) return invalid('day',pastDeadlineMessage);
    }
    delete data.day;
    delete data.month;
    delete data.year;
  }
  const contribution=mode==='savings'||mode==='withdraw';
  if (contribution && (!isVnd(data.amount) || data.amount==='0')) return invalid('amount','Nhập số tiền bằng số nguyên VND lớn hơn 0.');
  if(contribution){
    data.direction=mode==='withdraw'?'withdraw':'deposit';
    const payload=JSON.stringify([currentId,data]);if(lastContribution?.payload!==payload)lastContribution={payload,requestId:crypto.randomUUID()};data.requestId=lastContribution.requestId;
  }

  const base = '/api/goals';
  const url = mode==='create' ? base : `${base}/${currentId}${contribution ? '/contributions' : ''}`;
  const method = {create:'POST',edit:'PUT',savings:'POST',withdraw:'POST',remove:'DELETE'}[mode];
  const saveLabel = save.textContent;
  saving = true;
  error.hidden = true;
  save.disabled = cancel.disabled = true;
  if (contribution) savings.disabled = true;
  save.textContent = mode==='remove' ? 'Đang xóa…' : 'Đang lưu…';
  try {
    await financeRequest(url,method,mode==='remove' ? undefined : data);
    lastContribution=null;
    dialog.close();
    add.focus();
    notifyFinanceChanged();
    load();
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    saving = false;
    save.disabled = cancel.disabled = false;
    if (contribution) savings.disabled = false;
    save.textContent = saveLabel;
  }
});
onFinanceSession(load);
