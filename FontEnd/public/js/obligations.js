import { isFinanceDate, isVnd, localFinanceDate } from './transaction-policy.mjs';
import { canArchiveObligation, isLoan, isObligationDueDate, obligationLabels } from './obligation-policy.mjs';
import { financeForm, setFieldValue } from './finance-fields.js';
import { element, financeDate, financeRequest, notifyFinanceChanged, onFinanceSession, vnd } from './finance-api.js';

const byId=id=>document.getElementById(id);
const api='/api/obligations';
const editor=byId('due-editor'), payment=byId('due-payment'), history=byId('due-history'), endDialog=byId('due-end');
const form=byId('due-form'), paymentForm=byId('due-payment-form'), endForm=byId('due-end-form');
const deleteDialog=byId('due-delete'), deleteForm=byId('due-delete-form');
const filter=byId('due-filter'), archiveView=byId('due-view'), cards=byId('due-items');
const statusLabel={overdue:'Quá hạn',soon:'Sắp đến hạn',scheduled:'Đang theo dõi',undated:'Chưa hẹn ngày trả',paid:'Đã thanh toán',stopped:'Đã dừng nhắc'};
const trackOnlyLabel='Chỉ theo dõi, giữ nguyên số dư ví';
let items=[],selected,version=0,loadVersion=0;
const reminderRequests=new Set();

function action(label,callback) {
  const button=element('button',label,'button');
  button.type='button';
  button.addEventListener('click',callback);
  return button;
}

function feedback(node,text) {
  node.textContent=text;
  node.hidden=!text;
}

function row(label,value) {
  const item=element('div');
  item.append(element('dt',label),element('dd',value));
  return item;
}

function reminderAction(item,historyVersion) {
  if (item.archivedAt || item.kind!=='recurring' || (!item.canPay && item.status!=='stopped')) return null;
  const resuming=item.status==='stopped';
  const button=action(resuming ? 'Tiếp tục nhắc' : 'Dừng nhắc',async()=>{
    if (reminderRequests.has(item.id)) return;
    reminderRequests.add(item.id);
    button.disabled=true;
    const inHistory=()=>historyVersion===version && history.open;
    try {
      await financeRequest(`${api}/${item.id}/${resuming ? 'resume' : 'stop'}`,'POST',{});
      if (inHistory()) history.close();
      feedback(byId('due-notice'),resuming ? 'Đã tiếp tục nhắc khoản phí.' : 'Đã dừng nhắc khoản phí.');
      notifyFinanceChanged();
      await load();
    } catch (error) {
      feedback(byId(inHistory() ? 'due-history-state' : 'due-notice'),error.message);
    } finally {
      reminderRequests.delete(item.id);
      button.disabled=false;
    }
  });
  return button;
}

async function setArchive(item,button) {
  button.disabled=true;
  const archived=!item.archivedAt;
  try {
    await financeRequest(`${api}/${item.id}/archive`,'PUT',{archived});
    feedback(byId('due-notice'),archived ? 'Đã chuyển khoản vào Đã lưu trữ.' : 'Đã đưa khoản về danh sách theo dõi.');
    notifyFinanceChanged();
    await load();
  } catch (error) {
    feedback(byId('due-notice'),error.message);
  } finally {
    button.disabled=false;
  }
}

function openDelete(item) {
  selected=item;
  byId('due-delete-summary').textContent=`Xóa khoản “${item.title}” khỏi danh sách?`;
  formError(deleteForm);
  deleteDialog.showModal();
}

function card(item) {
  const view=element('li',undefined,'app-card goal-card');
  const status=element('span',item.archivedAt ? 'Đã lưu trữ' : statusLabel[item.status],'due-card-status');
  status.dataset.status=item.archivedAt ? 'archived' : item.status;
  const values=element('dl',undefined,'goal-card-values');
  if (isLoan(item.kind)) {
    values.append(row('Tiền gốc',vnd(item.amount)),row(item.kind==='lend' ? 'Đã thu' : 'Đã trả',vnd(item.paidAmount)),
      row(item.kind==='lend' ? 'Còn phải thu' : 'Còn phải trả',vnd(item.remaining)));
  } else {
    values.append(row('Số tiền mỗi kỳ',vnd(item.amount)),
      row('Kỳ đã thanh toán',item.totalPeriods!==null ? `${item.paymentCount}/${item.totalPeriods}` : String(item.paymentCount)));
    if (item.kind==='installment') values.append(row('Còn phải trả',vnd(item.remaining)));
    if (item.kind==='recurring' && item.totalPeriods!==null) {
      if (!item.stoppedAt) values.append(row('Kỳ còn phải trả',String(item.periodsRemaining)));
      values.append(row('Ngày kỳ cuối',financeDate(item.finalDue)));
    }
  }
  if (item.nextDue) values.append(row(isLoan(item.kind) ? 'Đến hạn' : 'Kỳ tiếp theo',financeDate(item.nextDue)));
  const actions=element('div',undefined,'finance-actions goal-card-actions');
  if (item.canPay) actions.append(action(item.kind==='lend' ? 'Ghi nhận thu nợ' : 'Ghi nhận thanh toán',()=>openPayment(item)));
  if (item.kind==='recurring' && item.canPay) actions.append(action('Đặt kỳ cuối',()=>openEnd(item)));
  actions.append(action('Lịch sử',()=>openHistory(item)));
  const reminder=reminderAction(item);
  if (reminder) actions.append(reminder);
  if (item.archivedAt || canArchiveObligation(item)) {
    actions.append(action(item.archivedAt ? 'Khôi phục' : 'Lưu trữ',event=>setArchive(item,event.currentTarget)));
  }
  if (item.canDelete) {
    const remove=action('Xóa',()=>openDelete(item));
    remove.classList.add('due-delete-button');
    actions.append(remove);
  }
  const description=[obligationLabels[item.kind],item.counterparty].filter(Boolean).join(' · ');
  view.append(element('h2',item.title),element('p',description,'due-card-desc'),status,values);
  if (item.note) view.append(element('p',item.note,'goal-card-note'));
  view.append(actions);
  return view;
}

function render() {
  const showArchived=archiveView.value==='archived';
  const grouped=items.filter(item=>Boolean(item.archivedAt)===showArchived &&
    (!filter.value || (filter.value==='loan' ? isLoan(item.kind) : item.kind===filter.value)));
  grouped.sort((a,b)=>{
    if (a.canPay!==b.canPay) return a.canPay ? -1 : 1;
    if (Boolean(a.nextDue)!==Boolean(b.nextDue)) return a.nextDue ? -1 : 1;
    return (a.nextDue ?? '').localeCompare(b.nextDue ?? '');
  });
  cards.replaceChildren(...grouped.map(card));
  byId('due-overdue').textContent=String(items.filter(item=>!item.archivedAt && item.status==='overdue').length);
  byId('due-soon').textContent=String(items.filter(item=>!item.archivedAt && item.status==='soon').length);
  feedback(byId('due-state'),grouped.length ? '' : showArchived ? 'Chưa có khoản lưu trữ trong nhóm này.' : 'Chưa có khoản nào trong nhóm này.');
}

async function load() {
  const request=++loadVersion;
  feedback(byId('due-state'),'Đang tải các khoản đến hạn…');
  try {
    const result=await financeRequest(api);
    if (request!==loadVersion) return;
    items=result.items;
    byId('due-principal').textContent=vnd(BigInt(result.balances.borrow)+BigInt(result.balances.installment));
    byId('due-receivable').textContent=vnd(result.balances.receivable);
    render();
  } catch (error) {
    if (request===loadVersion) feedback(byId('due-state'),error.message);
  }
}

function formError(target,text='') {
  feedback(target.querySelector('[role="alert"]'),text);
}

function field(id,control,visible,required=false) {
  byId(id).hidden=!visible;
  control.disabled=!visible;
  control.required=visible && required;
}

function changeEnd(target) {
  const {endMode,recurringPeriods,lastDue}=target.elements;
  for (const [input,mode] of [[recurringPeriods,'count'],[lastDue,'date']]) {
    const visible=endMode.value===mode;
    input.closest('label').hidden=!visible;
    input.disabled=!visible;
    input.required=visible;
  }
}

function changeInstallments() {
  const {kind,installmentChoice,installments}=form.elements;
  const installment=kind.value==='installment';
  field('due-installments-field',installmentChoice,installment,true);
  field('due-installments-custom',installments,installment && installmentChoice.value==='custom',true);
}

function changeKind() {
  const {kind,counterparty,openingWalletId,firstDue}=form.elements;
  const loan=isLoan(kind.value);
  firstDue.required=kind.value!=='lend';
  field('due-person-field',counterparty,loan,true);
  field('due-opening-field',openingWalletId,loan);
  changeInstallments();
  const endGroup=form.querySelector('[data-recurring-end]');
  endGroup.hidden=endGroup.disabled=kind.value!=='recurring';
  changeEnd(form);
  byId('due-person-label').textContent=kind.value==='lend' ? 'Người mượn' : 'Người cho vay';
  byId('due-opening-label').textContent=kind.value==='lend' ? 'Ví dùng để cho mượn (tùy chọn)' : 'Ví nhận tiền vay (tùy chọn)';
  feedback(byId('due-opening-hint'),!loan ? '' : kind.value==='lend'
    ? 'Chọn ví để trừ số tiền cho mượn khỏi số dư ví đó.'
    : 'Chọn ví để cộng số tiền vay vào số dư ví đó.');
  byId('due-amount-label').textContent=loan ? 'Số tiền gốc (VND)' : 'Số tiền mỗi kỳ (VND)';
  byId('due-date-label').textContent=kind.value==='lend' ? 'Ngày phải trả (tùy chọn)' : loan ? 'Ngày đến hạn' : 'Ngày đến hạn kỳ đầu';
}

function openEnd(item) {
  selected=item;
  endForm.reset();
  const fields=endForm.elements;
  fields.endMode.value=item.lastDue ? 'date' : item.recurringPeriods ? 'count' : 'open';
  fields.recurringPeriods.value=item.recurringPeriods ? item.periodsRemaining : '';
  setFieldValue(fields.lastDue,item.lastDue ?? '');
  changeEnd(endForm);
  byId('due-end-summary').textContent=`${item.title} · Đã thanh toán ${item.paymentCount} kỳ`;
  formError(endForm);
  endDialog.showModal();
}

function walletOptions(select,wallets,label) {
  const active=wallets.filter(wallet=>['cash','bank'].includes(wallet.kind));
  select.replaceChildren(new Option(label,''),...active.map(wallet=>new Option(`${wallet.name} · Khả dụng ${vnd(wallet.availableBalance)}`,wallet.id)));
  return active;
}

async function openEditor() {
  const current=++version;
  form.reset();
  changeKind();
  form.elements.openingWalletId.replaceChildren(new Option(trackOnlyLabel,''));
  formError(form);
  editor.showModal();
  try {
    const {wallets}=await financeRequest('/api/transactions/options');
    if (current===version && editor.open) walletOptions(form.elements.openingWalletId,wallets,trackOnlyLabel);
  } catch (error) {
    if (current===version && editor.open) formError(form,error.message);
  }
}

async function openPayment(item) {
  const current=++version;
  selected=item;
  paymentForm.reset();
  const fields=paymentForm.elements;
  setFieldValue(fields.amount,item.remaining && isLoan(item.kind) ? item.remaining : item.amount);
  setFieldValue(fields.date,localFinanceDate());
  fields.amount.readOnly=item.kind==='installment';
  field('due-category-field',fields.categoryId,!isLoan(item.kind),true);
  fields.categoryId.replaceChildren(new Option('Chọn danh mục chi',''));
  fields.walletId.replaceChildren(new Option('Đang tải ví…',''));
  byId('due-payment-title').textContent=item.kind==='lend' ? 'Ghi nhận thu nợ' : 'Ghi nhận thanh toán';
  byId('due-payment-wallet-label').textContent=item.kind==='lend' ? 'Ví nhận tiền' : 'Ví thanh toán';
  byId('due-payment-summary').textContent=item.nextDue ? `${item.title} · Hạn ${financeDate(item.nextDue)}` : item.title;
  const submit=paymentForm.querySelector('button[type=submit]');
  submit.disabled=true;
  formError(paymentForm);
  payment.showModal();
  try {
    const {wallets,categories}=await financeRequest('/api/transactions/options');
    if (current!==version || !payment.open) return;
    const active=walletOptions(fields.walletId,wallets,'Chọn ví');
    if (active.length===1) fields.walletId.value=active[0].id;
    const expense=categories.filter(category=>category.kind==='expense' && !category.hiddenAt);
    fields.categoryId.append(...expense.map(category=>new Option(category.name,category.id)));
    if (expense.length===1) fields.categoryId.value=expense[0].id;
    if (!active.length) formError(paymentForm,'Hãy tạo ví tiền mặt hoặc Ví tài khoản trong Ví của tôi.');
    else if (!isLoan(item.kind) && !expense.length) formError(paymentForm,'Hãy thêm danh mục chi trong Cài đặt.');
    else submit.disabled=false;
  } catch (error) {
    if (current===version && payment.open) formError(paymentForm,error.message);
  }
}

async function openHistory(item) {
  const current=++version;
  byId('due-history-title').textContent=`Lịch sử · ${item.title}`;
  const list=byId('due-history-items');
  list.replaceChildren();
  feedback(byId('due-history-state'),'Đang tải…');
  history.showModal();
  try {
    const data=await financeRequest(`${api}/${item.id}`);
    if (current!==version || !history.open) return;
    for (const entry of data.payments) {
      const line=element('li');
      const label=[financeDate(entry.date),entry.wallet,!isLoan(item.kind) ? `Kỳ ${entry.periodIndex+1}` : 'Tiền gốc'].join(' · ');
      line.append(element('span',label),element('strong',`${item.kind==='lend' ? '+' : '−'}${vnd(entry.amount)}`));
      list.append(line);
    }
    feedback(byId('due-history-state'),data.payments.length ? '' : 'Chưa ghi nhận thanh toán.');
    const reminder=reminderAction(data.item,current);
    if (reminder) {
      const line=element('li');
      line.append(reminder);
      list.append(line);
    }
  } catch (error) {
    if (current===version && history.open) feedback(byId('due-history-state'),error.message);
  }
}

function bindSave(target,dialog,build,method,successMessage) {
  let attempt;
  target.addEventListener('submit',async event=>{
    event.preventDefault();
    if (dialog.dataset.busy==='true') return;
    const data=Object.fromEntries(financeForm(target));
    const path=build(data);
    if (!path) return;
    const payload=JSON.stringify([path,data]);
    if (attempt?.payload!==payload) attempt={payload,id:crypto.randomUUID()};
    dialog.dataset.busy='true';
    target.querySelectorAll('button').forEach(button=>{button.disabled=true;});
    formError(target);
    try {
      await financeRequest(path,method,{...data,requestId:attempt.id});
      attempt=undefined;
      dialog.close();
      feedback(byId('due-notice'),successMessage);
      notifyFinanceChanged();
      await load();
    } catch (error) {
      formError(target,error.message);
      if (error.code==='OBLIGATION_CONFLICT') await load();
    } finally {
      dialog.dataset.busy='false';
      target.querySelectorAll('button').forEach(button=>{button.disabled=false;});
    }
  });
  dialog.addEventListener('close',()=>{attempt=undefined;});
}

function readEnd(data,target) {
  if (data.endMode==='count' && (!Number.isSafeInteger(Number(data.recurringPeriods)) || Number(data.recurringPeriods)<1)) {
    formError(target,'Nhập số kỳ còn phải trả từ 1 trở lên.');
    return false;
  }
  if (data.endMode==='date' && !isFinanceDate(data.lastDue)) {
    formError(target,'Nhập ngày kỳ cuối hợp lệ.');
    return false;
  }
  data.recurringPeriods=data.endMode==='count' ? Number(data.recurringPeriods) : null;
  data.lastDue=data.endMode==='date' ? data.lastDue : null;
  delete data.endMode;
  return true;
}

bindSave(form,editor,data=>{
  data.firstDue=data.firstDue==='' ? null : data.firstDue;
  if (!isVnd(data.amount) || data.amount==='0' || !isObligationDueDate(data.kind,data.firstDue)) {
    formError(form,'Kiểm tra số tiền và ngày đến hạn.');
    return null;
  }
  if (data.kind==='installment') {
    data.installments=Number(data.installmentChoice==='custom' ? data.installments : data.installmentChoice);
  }
  delete data.installmentChoice;
  data.openingWalletId=data.openingWalletId || null;
  if (data.kind==='recurring' && !readEnd(data,form)) return null;
  return api;
},'POST','Đã lưu khoản đến hạn.');
bindSave(endForm,endDialog,data=>{
  if (!readEnd(data,endForm)) return null;
  data.paymentCount=selected.paymentCount;
  return `${api}/${selected.id}/end`;
},'PUT','Đã cập nhật kỳ cuối.');
bindSave(paymentForm,payment,data=>{
  if (!isVnd(data.amount) || data.amount==='0' || !isFinanceDate(data.date) || data.date>localFinanceDate()) {
    formError(paymentForm,'Nhập số tiền hợp lệ và ngày thực tế từ hôm nay trở về trước.');
    return null;
  }
  data.periodIndex=selected.paymentCount;
  return `${api}/${selected.id}/payments`;
},'POST','Đã ghi nhận thanh toán.');
bindSave(deleteForm,deleteDialog,()=>`${api}/${selected.id}`,'DELETE','Đã xóa khoản.');

for (const dialog of [editor,payment,history,endDialog,deleteDialog]) {
  dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if (dialog.dataset.busy==='true') event.preventDefault();});
}
form.elements.kind.addEventListener('change',changeKind);
form.elements.installmentChoice.addEventListener('change',changeInstallments);
for (const target of [form,endForm]) target.elements.endMode.addEventListener('change',()=>changeEnd(target));
filter.addEventListener('change',render);
archiveView.addEventListener('change',render);
byId('due-add').addEventListener('click',openEditor);
onFinanceSession(load);
