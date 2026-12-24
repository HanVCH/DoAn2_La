import { localFinanceDate, validateTransaction } from './transaction-policy.mjs';
import { fieldValue, financeForm, setFieldValue } from './finance-fields.js';
import { element, financeCategoryIcon, financeDate, financeRequest, financeTime, kindLabel, notifyFinanceChanged, onFinanceSession, vnd } from './finance-api.js';
import { methodByKind, methodLabels, walletLabels } from './wallet-ui.js';
import { parseTransactionImageText } from './transaction-scan.mjs';

const byId = id => document.getElementById(id);
const filter = byId('tx-filter');
const editor = byId('tx-editor'), form = byId('tx-form');
const detail = byId('tx-detail'), confirm = byId('tx-confirm'), references = byId('tx-reference');
const referenceForm = byId('tx-reference-form');
const categoryDialog = byId('tx-category-dialog'), categoryForm = byId('tx-category-form');
const advanced = byId('tx-advanced'), filterToggle = byId('tx-filter-toggle');
const api = '/api/transactions';
let options = { wallets:[], archivedWallets:[], categories:[] };
let query = new URLSearchParams(), page = 1, pages = 1;
if(new URLSearchParams(location.search).get('kind')==='TRANSFER'){
  query.set('kind','TRANSFER');filter.elements.kind.value='TRANSFER';
}
let selected = null, editing = null, listRequest = 0, detailRequest = 0;
let openAfterSetup = false;
let categoryTarget = null;
let lastSave;
const walletCreateDialog=byId('tx-create-wallet-dialog');
const walletCreateForm=walletCreateDialog.querySelector('form');
const walletField=byId('tx-wallet-field');
const createWallet=byId('tx-create-wallet');
const scan = byId('tx-scan'), scanInput = byId('tx-scan-input'), scanButton = byId('tx-scan-pick');
const scanCancel = byId('tx-scan-cancel'), scanStatus = byId('tx-scan-status'), scanDuplicate = byId('tx-scan-duplicate');
let scanController, scanRevision = 0;

function message(node,text) {
  node.textContent = text;
  node.hidden = !text;
}
function buttons(dialog, locked) {
  for (const button of dialog.querySelectorAll('button')) button.disabled = locked;
  dialog.dataset.busy = String(locked);
}
function fillOptions(select, items, prompt, preferred = select.value) {
  select.replaceChildren(new Option(prompt,''), ...items.map(item=>new Option(item.name,item.id)));
  if (items.some(item=>item.id===preferred)) select.value = preferred;
}
function refreshCategories(fields, prompt, preferred) {
  const kind = fields.kind.value;
  const categories = options.categories.filter(item=>(!kind || item.kind===kind) && (fields===filter.elements || !item.hiddenAt || item.id===editing?.categoryId));
  fillOptions(fields.categoryId,categories.map(item=>item.hiddenAt ? {...item,name:`${item.name} (đã ẩn)`} : item),prompt,preferred);
  updateCategoryPreview(fields.categoryId);
}
function updateCategoryPreview(select) {
  const preview = select.parentElement.querySelector('[data-category-preview]');
  const category = options.categories.find(item=>item.id===select.value);
  preview.replaceChildren(...(category ? [financeCategoryIcon(category.icon,category.kind,category.name,category.color)] : []));
  preview.hidden = !category;
}
for (const fields of [filter.elements,form.elements]) {
  fields.categoryId.addEventListener('change',()=>updateCategoryPreview(fields.categoryId));
}
async function loadOptions({preferredWallet}={}) {
  options = await financeRequest(api+'/options');
  const archived = options.archivedWallets.map(wallet=>({...wallet,name:`${wallet.name} (đã lưu trữ)`}));
  fillOptions(filter.elements.walletId,[...options.wallets,...archived],'Tất cả');
  refreshCategories(filter.elements,'Tất cả');
  if (editor.open) {
    refreshPaymentMethods(form.elements.paymentMethod.value);
    refreshWallets({preferred:preferredWallet,forceChoice:!preferredWallet && !form.elements.walletId.value});
  }
}
function renderItems(items,matchId) {
  const list=byId('tx-items');
  list.replaceChildren(...items.map(item=>{
    const row = element('li');
    row.dataset.kind = item.kind;
    row.classList.toggle('tx-row-saved',matchId!==undefined && item.id===matchId);
    const transfer=item.kind==='TRANSFER';
    const description = transfer?`${item.source} → ${item.destination}`:item.note || item.category;
    const info = element('span',undefined,'tx-row-info');
    const metadata = [financeDate(item.date),transfer?'Chuyển nội bộ · Hoàn tất':item.wallet,transfer?item.note:methodLabels[item.paymentMethod]];
    if (item.note) metadata.push(item.category);
    info.append(element('strong',description),element('small',metadata.join(' · ')));
    const amount = element('strong',`${transfer?'↔ ':item.kind==='income'?'+':'−'}${vnd(item.amount)}`,'tx-row-amount');
    const icon = element('span',undefined,'tx-row-icon');
    icon.append(financeCategoryIcon(item.categoryIcon,item.kind,item.category,item.categoryColor));
    const more = element('span','›','tx-row-more');
    icon.setAttribute('aria-hidden','true');
    more.setAttribute('aria-hidden','true');
    const open = element('button',undefined,'tx-row');
    open.type='button';
    open.setAttribute('aria-label',`Xem chi tiết: ${description}, ${kindLabel(item.kind)} ${vnd(item.amount)}`);
    open.append(icon,info,amount,more);
    open.addEventListener('click',()=>transfer?showTransfer(item):showDetail(item.id));
    row.append(open);
    return row;
  }));
  list.hidden=!items.length;
  list.querySelector('.tx-row-saved')?.scrollIntoView({block:'nearest'});
}
function showTransfer(item){
  byId('tx-edit').hidden=byId('tx-delete').hidden=true;
  byId('tx-detail-data').replaceChildren(element('h3','Chuyển tiền nội bộ'),element('p',`${item.source} → ${item.destination}`),element('strong',vnd(item.amount)),element('p',`${financeDate(item.date)} · Hoàn tất`),element('p',item.note||''));detail.showModal();
}
async function loadList(matchId) {
  const requestId = ++listRequest;
  const parameters = new URLSearchParams(query);
  parameters.set('page',String(page));
  if (matchId) parameters.set('matchId',matchId);
  message(byId('tx-cycle-note'),'');
  message(byId('tx-state'),'Đang tải giao dịch…');
  byId('tx-items').hidden=true;
  byId('tx-items').setAttribute('aria-busy','true');
  message(byId('tx-error'),'');
  byId('tx-pagination').hidden = true;
  try {
    const transfer=parameters.get('kind')==='TRANSFER';
    if(transfer){
      for(const key of ['kind','categoryId','paymentMethod','min','max','deleted','sort','matchId'])parameters.delete(key);
      if(parameters.get('period')){parameters.delete('period');const summary=await financeRequest('/api/finance/summary');parameters.set('from',summary.cycle.from);parameters.set('to',summary.cycle.through);}
    }
    const result = await financeRequest((transfer?'/api/wallets/transfers':api)+'?'+parameters);
    if (requestId!==listRequest) return;
    page=result.page; pages=result.pages;
    if (result.cycle) message(byId('tx-cycle-note'),`Kỳ tài chính ${financeDate(result.cycle.from)} – ${financeDate(result.cycle.through)}`);
    byId('tx-count').textContent = `${result.total} giao dịch`;
    renderItems(result.items,matchId);
    const filtered = [...query.keys()].some(key=>key!=='sort');
    const empty = filtered ? 'Không có giao dịch phù hợp với bộ lọc.' : 'Chưa có giao dịch. Hãy thêm giao dịch đầu tiên.';
    message(byId('tx-state'),result.total ? '' : empty);
    byId('tx-page').textContent = `Trang ${page}/${pages}`;
    byId('tx-prev').disabled = page<=1;
    byId('tx-next').disabled = page>=pages;
    byId('tx-pagination').hidden = !result.total;
    if (matchId && !result.matchesFilter) {
      const notice=byId('tx-notice');
      message(notice,'Đã lưu giao dịch. Giao dịch nằm ngoài bộ lọc hiện tại. ');
      const open=element('button','Xem giao dịch vừa lưu','tx-notice-action');
      open.type='button';
      open.addEventListener('click',()=>showDetail(matchId));
      notice.append(open);
    }
  } catch (error) {
    if (requestId!==listRequest) return;
    renderItems([]);
    byId('tx-count').textContent = '';
    message(byId('tx-state'),'');
    message(byId('tx-error'),error.message || 'Chưa thể tải giao dịch. Hãy áp dụng lại bộ lọc.');
  } finally {
    if (requestId===listRequest) byId('tx-items').removeAttribute('aria-busy');
  }
}
const changeFields = {
  kind:['Loại',kindLabel], amount:['Số tiền',vnd], date:['Ngày',financeDate],
  wallet:['Ví',String], category:['Danh mục',String], note:['Ghi chú',value=>value || 'Không có'],
};
async function showDetail(id) {
  const current = ++detailRequest;
  const content = byId('tx-detail-data');
  selected=null;
  byId('tx-edit').hidden=true; byId('tx-delete').hidden=true;
  content.replaceChildren(element('p','Đang tải chi tiết…'));
  detail.showModal();
  try {
    const [item, history] = await Promise.all([financeRequest(api+'/'+id),financeRequest(api+'/'+id+'/history')]);
    if (current!==detailRequest) return;
    selected=item;
    const list = element('ul',undefined,'finance-history');
    for (const entry of history) {
      const row = element('li');
      const action = {create:'Thêm',update:'Sửa',delete:'Xóa'}[entry.action];
      row.append(element('strong',`${action} · ${financeTime(entry.changedAt)}`));
      const changes = [];
      for (const [key,[label,format]] of Object.entries(changeFields)) {
        const before=entry.beforeState?.[key], after=entry.afterState?.[key];
        if (entry.action==='update' && before!==after) changes.push(`${label}: ${format(before)} → ${format(after)}`);
        if (entry.action!=='update') changes.push(`${label}: ${format(after ?? before)}`);
      }
      row.append(element('p',changes.length ? changes.join(' · ') : 'Nội dung giao dịch giữ nguyên.'));
      list.append(row);
    }
    const summary = element('div',undefined,'tx-detail-summary');
    const total = element('strong');
    total.append(financeCategoryIcon(item.categoryIcon,item.kind,item.category,item.categoryColor),document.createTextNode(`${kindLabel(item.kind)} · ${vnd(item.amount)}`));
    summary.append(
      total,
      element('p',`${financeDate(item.date)} · ${item.wallet} · ${item.category}${item.deletedAt?' · Đã xóa':''}`),
    );
    if (item.note) summary.append(element('p',item.note));
    content.replaceChildren(summary,element('h3','Lịch sử thay đổi'),list);
    byId('tx-edit').hidden=Boolean(item.deletedAt);
    byId('tx-delete').hidden=Boolean(item.deletedAt);
  } catch (error) {
    if (current===detailRequest) content.replaceChildren(element('p',error.message,'finance-error'));
  }
}

function openEditor(item) {
  const hasWallet = options.wallets.length || options.archivedWallets.some(wallet=>wallet.id===item?.walletId);
  if (!hasWallet || !options.categories.some(category=>!category.hiddenAt || category.id===item?.categoryId)) {
    openAfterSetup = !item;
    message(referenceForm.querySelector('.finance-error'),'');
    references.showModal();
    return;
  }
  editing=item;
  form.reset();
  resetScan();
  scan.hidden=Boolean(item);
  showFieldErrors({});
  form.elements.kind.value=item?.kind || (options.categories.some(category=>category.kind==='expense' && !category.hiddenAt)?'expense':'income');
  refreshCategories(form.elements,'Chọn danh mục',item?.categoryId || '');
  const preferred=item?.walletId||options.preferences?.defaultWalletId;
  const preferredWallet=editorWallets().find(wallet=>wallet.id===preferred);
  refreshPaymentMethods(item?.paymentMethod || options.preferences?.defaultPaymentMethod || methodByKind[preferredWallet?.kind]);
  refreshWallets({preferred});
  setFieldValue(form.elements.date,item?.date || localFinanceDate());
  setFieldValue(form.elements.amount,item?.amount || '');
  form.elements.note.value=item?.note || '';
  byId('tx-editor-title').textContent=item?'Sửa giao dịch':'Thêm giao dịch';
  message(form.querySelector('[role="alert"]'),'');
  editor.showModal();
}
function editorWallets() {
  const archived=options.archivedWallets.find(wallet=>wallet.id===editing?.walletId);
  return archived ? [...options.wallets,{...archived,name:`${archived.name} (đã lưu trữ)`}] : options.wallets;
}

function refreshPaymentMethods(preferred) {
  const methods=editorWallets().map(wallet=>methodByKind[wallet.kind]);
  const available=new Set(['CASH','BANK_TRANSFER',...methods]);
  const select=form.elements.paymentMethod;
  select.replaceChildren(...Object.entries(methodLabels).filter(([method])=>available.has(method)).map(([method,label])=>new Option(label,method)));
  select.value=available.has(preferred) ? preferred : methods.includes('CASH') ? 'CASH' : methods[0] ?? 'CASH';
}

function refreshWallets({preferred=form.elements.walletId.value,forceChoice=false}={}) {
  const method=form.elements.paymentMethod.value;
  const items=editorWallets().filter(wallet=>methodByKind[wallet.kind]===method);
  const automatic=items.length===1 && method!=='BANK_TRANSFER';
  const selected=[preferred,options.preferences?.defaultWalletId].find(id=>items.some(wallet=>wallet.id===id));
  const walletId=automatic ? items[0].id : forceChoice ? '' : selected ?? (items.length===1 ? items[0].id : '');
  fillOptions(form.elements.walletId,items.map(wallet=>({...wallet,name:`${wallet.name} · Khả dụng ${vnd(wallet.availableBalance)}`})),'Chọn ví',walletId);
  walletField.hidden=automatic || !items.length;
  message(byId('tx-wallet-auto'),automatic ? `Ví ghi nhận: ${items[0].name}` : '');
  byId('tx-wallet-missing').hidden=items.length>0;
  if (!items.length) {
    const bank=method==='BANK_TRANSFER';
    byId('tx-wallet-missing-text').textContent=bank ? 'Bạn chưa có Ví tài khoản đang hoạt động.' : 'Bạn chưa có ví tiền mặt đang hoạt động.';
    createWallet.textContent=bank ? 'Tạo Ví tài khoản' : 'Tạo ví tiền mặt';
  }
}

function scanStatusText(text,warning=false) {
  scanStatus.classList.toggle('tx-scan-warning',warning);
  message(scanStatus,text);
}

function resetScan() {
  scanRevision++;
  scanController?.abort();
  scanController=undefined;
  scanInput.value='';
  scanButton.disabled=false;
  scanCancel.hidden=true;
  scan.removeAttribute('aria-busy');
  scanStatusText('');
  message(scanDuplicate,'');
}

function applyScan(result) {
  const fields=form.elements;
  showFieldErrors({});
  message(form.querySelector('[role="alert"]'),'');
  if (result.kind) fields.kind.value=result.kind;
  const category = result.categoryKey && options.categories.find(item=>!item.hiddenAt && item.kind===fields.kind.value && item.defaultKey===result.categoryKey);
  refreshCategories(fields,'Chọn danh mục',category?.id || fields.categoryId.value);
  if (result.paymentMethod) fields.paymentMethod.value=result.paymentMethod;
  refreshWallets({forceChoice:true});
  if (result.amount) setFieldValue(fields.amount,result.amount);
  if (result.date || fieldValue(fields.date)===localFinanceDate()) setFieldValue(fields.date,result.date || '');
  if (result.note) fields.note.value=result.note;
  const missing = [
    !result.amount && (result.ambiguousAmount?'có nhiều số tiền cần phân biệt':'chưa đọc được số tiền'),
    !result.date && (result.ambiguousDate?'có nhiều ngày cần phân biệt':'chưa đọc được ngày giao dịch'),
    !result.kind && 'chưa xác định khoản thu hay chi',
  ].filter(Boolean);
  const verify=fields.walletId.value ? 'Hãy kiểm tra thông tin và ví ghi nhận trước khi lưu.' : 'Hãy kiểm tra thông tin và chọn ví trước khi lưu.';
  scanStatusText(missing.length
    ? `Cần kiểm tra: ${missing.join(', ')}. ${verify}`
    : `Đã điền thông tin từ ảnh. ${verify}`, Boolean(missing.length));
}

async function warnDuplicate({amount,date},revision) {
  if (!amount || !date) return;
  const query = new URLSearchParams({from:date,to:date,min:amount,max:amount});
  try {
    const result = await financeRequest(api+'?'+query);
    if (editor.open && revision===scanRevision && result.items.length) {
      message(scanDuplicate,'Có giao dịch cùng ngày và số tiền. Hãy kiểm tra để tránh ghi trùng.');
    }
  } catch {
    // The optional duplicate lookup must not prevent reviewing or saving the draft.
  }
}

scanButton.addEventListener('click',()=>scanInput.click());
scanCancel.addEventListener('click',()=>{
  resetScan();
  scanStatusText('Đã dừng quét. Bạn có thể chọn lại ảnh hoặc nhập tay.');
  scanButton.focus();
});
editor.addEventListener('close',resetScan);
scanInput.addEventListener('change',async()=>{
  const [file]=scanInput.files;
  if (!file || editing || !editor.open || editor.dataset.busy==='true') return;
  resetScan();
  const initial=JSON.stringify([...financeForm(form)]);
  const revision=scanRevision;
  const controller = new AbortController();
  scanController=controller;
  scanButton.disabled=true;
  scanCancel.hidden=false;
  scan.setAttribute('aria-busy','true');
  scanStatusText('Đang chuẩn bị đọc ảnh…');
  try {
    const { readTransactionImage } = await import('./transaction-ocr.js');
    if (controller.signal.aborted) return;
    const recognized = await readTransactionImage(file,{signal:controller.signal,
      progress:percent=>{if (revision===scanRevision) scanStatusText(`Đang đọc ảnh… ${percent}%`);},
    });
    if (revision!==scanRevision || !editor.open) return;
    if (JSON.stringify([...financeForm(form)])!==initial) {
      scanStatusText('Form đã thay đổi trong lúc quét. Hãy chọn lại ảnh nếu muốn điền tự động.',true);
      return;
    }
    const result = parseTransactionImageText(recognized);
    if (result.blocked) {
      scanStatusText('Ảnh có dấu hiệu giao dịch đang chờ, đã hủy hoặc thất bại. Hãy kiểm tra trạng thái trước khi ghi sổ.',true);
      return;
    }
    if (!result.amount && !result.date && !result.note) {
      scanStatusText('Chưa nhận diện được thông tin. Hãy chọn ảnh rõ hơn hoặc điền tay.',true);
      return;
    }
    applyScan(result);
    warnDuplicate(result,revision);
  } catch(error) {
    if (revision===scanRevision) scanStatusText(error.message || 'Chưa quét được ảnh. Hãy thử lại.',true);
  } finally {
    if (revision===scanRevision) {
      scanController=undefined;
      scanButton.disabled=false;
      scanCancel.hidden=true;
      scan.removeAttribute('aria-busy');
    }
  }
});
form.elements.paymentMethod.addEventListener('change',()=>{
  refreshWallets();
  form.elements.walletId.removeAttribute('aria-invalid');
  message(byId('tx-field-walletId'),'');
});
createWallet.addEventListener('click',()=>{
  const bank=form.elements.paymentMethod.value==='BANK_TRANSFER';
  walletCreateForm.reset();
  byId('tx-create-wallet-title').textContent=createWallet.textContent;
  byId('tx-create-wallet-bank').hidden=!bank;
  walletCreateForm.elements.bankName.disabled=!bank;
  message(walletCreateForm.querySelector('[role="alert"]'),'');
  walletCreateDialog.showModal();
});
walletCreateForm.addEventListener('submit',event=>{
  event.preventDefault();
  const data=Object.fromEntries(financeForm(walletCreateForm));
  const kind=walletCreateForm.elements.bankName.disabled ? 'cash' : 'bank';
  mutate(walletCreateDialog,()=>financeRequest('/api/wallets','POST',{...data,kind,currency:'VND',note:''}),async wallet=>{
    await loadOptions({preferredWallet:wallet.id});
    form.elements.walletId.removeAttribute('aria-invalid');
    message(byId('tx-field-walletId'),'');
    (walletField.hidden ? form.elements.paymentMethod : form.elements.walletId).focus();
    notifyFinanceChanged();
  });
});

function showFieldErrors(errors, focus = false) {
  for (const [name,fieldError] of Object.entries(changeFieldsForForm)) {
    const input = form.elements[name];
    const error = errors[name] || '';
    message(fieldError,error);
    if (error) input.setAttribute('aria-invalid','true');
    else input.removeAttribute('aria-invalid');
  }
  const firstError = Object.keys(errors)[0];
  if (focus && firstError) {
    if (firstError==='kind') form.querySelector('[name="kind"]').focus();
    else if (firstError==='walletId' && walletField.hidden) (byId('tx-wallet-missing').hidden ? form.elements.paymentMethod : createWallet).focus();
    else form.elements[firstError]?.focus();
  }
}
const changeFieldsForForm = Object.fromEntries(['amount','categoryId','walletId','date','note'].map(name=>[name,byId('tx-field-'+name)]));

async function mutate(dialog,work,onSuccess) {
  if (dialog.dataset.busy==='true') return;
  const errorNode = dialog.querySelector('[role="alert"]');
  const submit = dialog.querySelector('button[type="submit"]');
  const submitLabel = submit?.textContent;
  message(errorNode,'');
  buttons(dialog,true);
  if (submit) submit.textContent = 'Đang lưu…';
  let data;
  try { data = await work(); }
  catch (error) {
    if (dialog===editor && error.fields) {
      showFieldErrors(error.fields,true);
      message(errorNode,error.message);
    } else message(errorNode,error.fields ? Object.values(error.fields).join(' ') : error.message);
    return;
  } finally {
    buttons(dialog,false);
    if (submit) submit.textContent = submitLabel;
  }
  dialog.close();
  await onSuccess(data);
}
form.addEventListener('submit',event=>{
  event.preventDefault();
  if (scanController) {
    scanStatusText('Ảnh đang được đọc. Hãy đợi kết quả hoặc bấm Dừng quét để nhập tay.');
    return;
  }
  const data = Object.fromEntries(financeForm(form));
  const errors = validateTransaction(data);
  showFieldErrors(errors,true);
  if (Object.keys(errors).length) {
    message(form.querySelector('[role="alert"]'),'Hãy kiểm tra các trường được đánh dấu.');
    return;
  }
  if (editing) data.revision=editing.revision;
  else {const payload=JSON.stringify(data);if(lastSave?.payload!==payload)lastSave={payload,requestId:crypto.randomUUID()};data.requestId=lastSave.requestId;}
  mutate(editor,()=>financeRequest(editing?api+'/'+editing.id:api,editing?'PUT':'POST',data),async item=>{
    message(byId('tx-notice'),'Đã lưu giao dịch.');
    lastSave=null;
    notifyFinanceChanged();
    await loadList(item.id);
  });
});
byId('tx-delete-form').addEventListener('submit',event=>{
  event.preventDefault();
  mutate(confirm,()=>financeRequest(api+'/'+selected.id,'DELETE',{revision:selected.revision}),async ()=>{
    message(byId('tx-notice'),'Đã xóa giao dịch. Bạn vẫn có thể xem lịch sử trong mục Đã xóa.');
    notifyFinanceChanged();
    await loadList();
  });
});
function saveOption(data) {
  mutate(references,()=>financeRequest(api+'/options','POST',data),async ()=>{
    try {
      await loadOptions();
      notifyFinanceChanged();
      message(byId('tx-notice'),'Đã cập nhật ví và danh mục.');
      if (openAfterSetup && options.wallets.length && options.categories.length) {
        openAfterSetup = false;
        openEditor(null);
      }
    } catch (error) { message(byId('tx-error'),error.message); }
  });
}
referenceForm.addEventListener('submit',event=>{event.preventDefault();saveOption(Object.fromEntries(new FormData(referenceForm)));});
referenceForm.elements.resource.addEventListener('change',()=>{
  const isWallet = referenceForm.elements.resource.value==='wallet';
  byId('tx-reference-kind').hidden = isWallet;
  referenceForm.querySelector('.category-icon-picker').hidden = isWallet;
});
byId('tx-starter').addEventListener('click',()=>saveOption({resource:'starter'}));
byId('tx-add').addEventListener('click',()=>openEditor(null));
const walletListDialog = byId('tx-wallet-list');
let walletListRequest = 0;
async function loadWalletList() {
  const request=++walletListRequest;
  const status=byId('tx-wallet-list-status'), list=byId('tx-wallet-list-items'), retry=byId('tx-wallet-list-retry');
  message(status,'Đang tải danh sách ví…');list.hidden=true;retry.hidden=true;
  try {
    const {items}=await financeRequest('/api/wallets');
    if(request!==walletListRequest)return;
    const kinds=walletLabels;
    list.replaceChildren(...items.map(wallet=>{
      const row=element('li');
      const description=element('div',undefined,'finance-entry');
      description.append(element('strong',wallet.name),element('small',`${kinds[wallet.kind]}${wallet.archivedAt ? ' · Đã lưu trữ' : ''}`));
      row.append(description,element('span',`${wallet.kind==='credit' ? 'Dư nợ' : 'Số dư'}: ${vnd(wallet.balance)}`));
      return row;
    }));
    list.hidden=!items.length;message(status,items.length ? '' : 'Bạn chưa có ví nào.');
  } catch(failure) {
    if(request!==walletListRequest)return;
    message(status,failure.message || 'Chưa thể tải danh sách ví.');retry.hidden=false;
  }
}
byId('tx-wallets').addEventListener('click',()=>{walletListDialog.showModal();loadWalletList();});
byId('tx-wallet-list-retry').addEventListener('click',loadWalletList);
function openCategoryDialog(target) {
  categoryTarget = target;
  categoryForm.reset();
  const kind = target.elements.kind.value;
  const kindSelect = categoryForm.elements.kind;
  kindSelect.value = kind || 'expense';
  kindSelect.disabled = Boolean(kind);
  byId('tx-category-kind-choice').hidden = Boolean(kind);
  byId('tx-category-kind-fixed').hidden = !kind;
  byId('tx-category-kind-value').textContent = kind ? kindSelect.selectedOptions[0].textContent : '';
  message(categoryForm.querySelector('[role="alert"]'),'');
  categoryDialog.showModal();
}
byId('tx-editor-new-category').addEventListener('click',()=>openCategoryDialog(form));
byId('tx-filter-new-category').addEventListener('click',()=>openCategoryDialog(filter));
categoryForm.addEventListener('submit',event=>{
  event.preventDefault();
  const name = categoryForm.elements.name.value.trim();
  if (!name) {
    message(categoryForm.querySelector('[role="alert"]'),'Vui lòng nhập tên danh mục.');
    categoryForm.elements.name.focus();
    return;
  }
  const target = categoryTarget;
  const data = {resource:'category',name,kind:target.elements.kind.value || categoryForm.elements.kind.value,icon:categoryForm.elements.icon.value};
  mutate(categoryDialog,()=>financeRequest(api+'/options','POST',data),category=>{
    options.categories.push(category);
    options.categories.sort((a,b)=>a.name.localeCompare(b.name,'vi'));
    refreshCategories(filter.elements,'Tất cả',target===filter ? category.id : undefined);
    if (target===form) {
      refreshCategories(form.elements,'Chọn danh mục',category.id);
      message(byId('tx-field-categoryId'),'');
      form.elements.categoryId.removeAttribute('aria-invalid');
    }
    target.elements.categoryId.focus();
  });
});
byId('tx-edit').addEventListener('click',()=>{detail.close();openEditor(selected);});
byId('tx-delete').addEventListener('click',()=>{
  detail.close();
  message(confirm.querySelector('.finance-error'),'');
  byId('tx-delete-description').textContent=`Xóa giao dịch “${selected.note || selected.category}” với số tiền ${vnd(selected.amount)}?`;
  confirm.showModal();
});
for (const dialog of [editor,detail,confirm,references,categoryDialog,walletListDialog,walletCreateDialog]) {
  dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if(dialog.dataset.busy==='true')event.preventDefault();});
}
form.addEventListener('change',event=>{
  if (event.target.name==='kind') refreshCategories(form.elements,'Chọn danh mục');
});
form.addEventListener('input',event=>{
  if (['kind','date','amount'].includes(event.target.name) && !scanController) {
    scanRevision++;
    message(scanDuplicate,'');
  }
  const fieldError = changeFieldsForForm[event.target.name];
  if (fieldError) {
    message(fieldError,'');
    event.target.removeAttribute('aria-invalid');
  }
});
filter.elements.kind.addEventListener('change',()=>{refreshCategories(filter.elements,'Tất cả');const transfer=filter.elements.kind.value==='TRANSFER';for(const key of ['categoryId','paymentMethod','min','max','deleted','sort'])filter.elements[key].disabled=transfer;byId('tx-filter-new-category').disabled=transfer;});
function toggleFilters(open) {
  advanced.hidden = !open;
  filterToggle.setAttribute('aria-expanded',String(open));
}
filterToggle.addEventListener('click',()=>toggleFilters(advanced.hidden));
function applyFilters() {
  filter.elements.q.value=filter.elements.q.value.trim();
  query = new URLSearchParams([...financeForm(filter)].filter(([,value])=>value!==''));
  const filterCount = [...query.keys()].filter(key=>!['sort','deleted','q'].includes(key)).length;
  message(byId('tx-filter-count'),filterCount ? String(filterCount) : '');
  byId('tx-filter-reset').hidden = !filterCount && !query.has('q') && !query.has('deleted') && query.get('sort')==='newest';
  page=1;
  message(byId('tx-notice'),'');
  loadList();
}
filter.addEventListener('submit',event=>{
  event.preventDefault();
  const closeFilters = event.submitter===byId('tx-apply-advanced');
  if (closeFilters) {
    toggleFilters(false);
    filterToggle.focus();
  }
  applyFilters();
});
function toggleCycleDates() {
  filter.elements.from.disabled = filter.elements.to.disabled = filter.elements.period.checked;
}
filter.elements.period.addEventListener('change',toggleCycleDates);
filter.addEventListener('reset',()=>setTimeout(()=>{toggleCycleDates();filter.elements.kind.dispatchEvent(new Event('change'));applyFilters();},0));
filter.elements.sort.addEventListener('change',applyFilters);
filter.elements.deleted.addEventListener('change',applyFilters);
byId('tx-prev').addEventListener('click',()=>{if(page>1){page--;loadList();}});
byId('tx-next').addEventListener('click',()=>{if(page<pages){page++;loadList();}});
filter.elements.kind.dispatchEvent(new Event('change'));
onFinanceSession(()=>{
  loadOptions().catch(error=>message(byId('tx-error'),error.message));
  loadList();
});
