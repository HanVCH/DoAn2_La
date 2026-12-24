import { ageFromBirthDate, profileInput } from './profile-policy.mjs';
import { setupPasswordToggles } from './auth-ui.js';
import { normalizeProvince } from './provinces.mjs';
import { fieldValue, financeForm, setFieldValue } from './finance-fields.js';
import { financeCycle } from './transaction-policy.mjs';
import { element, financeCategoryIcon, financeDate, financeRequest, formatVnd, notifyFinanceChanged, onFinanceSession, setFinancePreferences } from './finance-api.js';

const api = '/api/settings';
const byId = id=>document.getElementById(id);
const content = byId('settings-content'), retry = byId('settings-retry');
const preferences = byId('settings-preferences-form'), profile = byId('settings-profile-form'), password = byId('settings-password-form');
const categoryDialog = byId('settings-category-dialog'), categoryForm = categoryDialog.querySelector('form');
const profileFields = ['fullName','birthDate','hometown','monthlyIncome','usagePurpose','usagePurposeNote'];
const dirty = new Set();
let selectedCategory, requestId = 0;
let categories = [];
const search = byId('settings-category-search');
const filters = [...content.querySelectorAll('[name="settings-category-filter"]')];
const tablist = content.querySelector('[role="tablist"]');
const tabs = [...tablist.querySelectorAll('[role="tab"]')];

function activateTab(tab) {
  for (const item of tabs) {
    const active = item===tab;
    item.setAttribute('aria-selected',String(active));
    item.tabIndex = active ? 0 : -1;
    byId(item.getAttribute('aria-controls')).hidden = !active;
  }
  if (!content.hidden) {
    const tabBounds = tab.getBoundingClientRect();
    const listBounds = tablist.getBoundingClientRect();
    if (tabBounds.left<listBounds.left) tablist.scrollLeft += tabBounds.left-listBounds.left-8;
    if (tabBounds.right>listBounds.right) tablist.scrollLeft += tabBounds.right-listBounds.right+8;
  }
}

function syncTab() {
  activateTab(tabs.find(tab=>'#'+tab.getAttribute('aria-controls')===location.hash) ?? tabs[0]);
}

function selectTab(tab) {
  if (tab.getAttribute('aria-selected')==='true') return;
  activateTab(tab);
  history.pushState(null,'','#'+tab.getAttribute('aria-controls'));
}

window.addEventListener('hashchange',syncTab);
window.addEventListener('popstate',syncTab);
for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click',()=>selectTab(tab));
  tab.addEventListener('keydown',event=>{
    const targets = { ArrowLeft:(index+tabs.length-1)%tabs.length, ArrowRight:(index+1)%tabs.length, Home:0, End:tabs.length-1 };
    if (!Object.hasOwn(targets,event.key)) return;
    event.preventDefault();
    const target = tabs[targets[event.key]];
    selectTab(target);
    target.focus();
  });
}
tablist.setAttribute('aria-orientation','horizontal');
syncTab();

function message(node,text='',failure=false) {
  node.textContent = text;
  node.hidden = !text;
  node.classList.toggle('finance-error',failure);
}

function button(label,click) {
  const control = element('button',label,'button');
  control.type = 'button';
  control.addEventListener('click',click);
  return control;
}

const searchKey = value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('vi').replaceAll('đ','d').trim();

function renderCategoryFilter() {
  const activeFilter = filters.find(control=>control.checked);
  const query = searchKey(search.value);
  const focusedRow = document.activeElement.closest('.settings-category-row');
  const focusedAction = document.activeElement.dataset.action;
  let activeRows = [];
  for (const group of content.querySelectorAll('[data-category-group]')) {
    const kind = group.dataset.categoryGroup;
    const matching = categories.filter(item=>kind==='hidden' ? item.hiddenAt : !item.hiddenAt && item.kind===kind);
    content.querySelector(`[data-category-count="${kind}"]`).textContent = matching.length;
    const list = matching.filter(item=>searchKey(item.name).includes(query));
    group.hidden = kind!==activeFilter.value;
    byId(`settings-${kind}-empty`).hidden = Boolean(matching.length) || Boolean(query);
    const rows = list.map(category=>{
      const row = element('li',undefined,'settings-category-row');
      row.dataset.categoryId = category.id;
      const identity = element('div',undefined,'settings-category-identity');
      const title = element('strong',category.name);
      const metadata = (category.defaultKey ? 'Mặc định' : 'Cá nhân')+(category.hiddenAt ? ` · ${category.kind==='income'?'Thu nhập':'Chi tiêu'} · Đã ẩn` : '');
      const description = element('div',undefined,'finance-entry');
      description.append(title,element('small',metadata));
      const icon = element('span',undefined,'settings-category-icon');
      icon.append(financeCategoryIcon(category.icon,category.kind,category.name,category.color));
      identity.append(icon,description);
      const actions = element('div',undefined,'finance-actions');
      const edit = button('Sửa',()=>openCategory(category));
      const visibility = button(category.hiddenAt ? 'Hiện lại' : 'Ẩn',event=>toggleCategory(category,event.currentTarget));
      edit.dataset.action = 'edit';
      visibility.dataset.action = 'visibility';
      actions.append(edit,visibility);
      row.append(identity,actions);
      return row;
    });
    byId(`settings-${kind}`).replaceChildren(...rows);
    if (!group.hidden) activeRows = rows;
  }
  byId('settings-search-empty').hidden = !query || Boolean(activeRows.length);
  if (focusedRow) {
    const replacement = activeRows.find(row=>row.dataset.categoryId===focusedRow.dataset.categoryId);
    (replacement?.querySelector(`[data-action="${focusedAction}"]`) ?? activeFilter).focus();
  }
}

function renderCategories(nextCategories) {
  categories = nextCategories;
  byId('category-defaults').hidden = categories.filter(category=>category.defaultKey).length>=5;
  renderCategoryFilter();
}

for (const control of filters) control.addEventListener('change',renderCategoryFilter);
search.addEventListener('input',renderCategoryFilter);

function previews() {
  byId('settings-number-preview').textContent = formatVnd('1234567',preferences.elements.numberStyle.value);
  const cycle = financeCycle(undefined,Number(preferences.elements.cycleStartDay.value));
  byId('settings-cycle-preview').textContent = `${financeDate(cycle.from)} – ${financeDate(cycle.to)}`;
}

function showPreferences(value) {
  for (const key of ['numberStyle','cycleStartDay','defaultWalletId','defaultPaymentMethod']) preferences.elements[key].value = value[key] ?? '';
  previews();
}

function togglePurpose() {
  const other = profile.elements.usagePurpose.value==='other';
  byId('purpose-note-field').hidden = !other;
  profile.elements.usagePurposeNote.disabled = !other;
}

function showProfile(value) {
  for (const key of profileFields) setFieldValue(profile.elements[key],key==='hometown' ? normalizeProvince(value[key]) : value[key] ?? '');
  togglePurpose();
  previewAge();
}

function previewAge() {
  const age = ageFromBirthDate(fieldValue(profile.elements.birthDate));
  byId('age-hint').textContent = age===null ? 'Tuổi được tính từ ngày sinh.' : `${age} tuổi`;
  byId('age-hint').classList.toggle('settings-age',age!==null);
}

setupPasswordToggles(password);
password.elements.password.addEventListener('input',event=>{
  const value = event.target.value;
  const variety = [/\p{Ll}/u,/\p{Lu}/u,/\p{N}/u,/[^\p{L}\p{N}\s]/u].filter(pattern=>pattern.test(value)).length;
  const length = [...value].length;
  const level = length===0 ? 0 : length<8 ? 1 : Math.min(4,1+Number(length>=12)+Number(length>=16)+Number(variety>=3));
  byId('settings-strength').dataset.level = level;
  byId('settings-strength-label').textContent = `Độ mạnh: ${['Chưa nhập','Yếu','Trung bình','Khá','Mạnh'][level]}`;
});

async function load() {
  const request = ++requestId;
  retry.hidden = true;
  if (content.hidden) message(byId('settings-state'),'Đang tải cài đặt…');
  try {
    const data = await financeRequest(api);
    if (request!==requestId) return;
    setFinancePreferences(data.preferences);
    if (!dirty.has(preferences)) {
      preferences.elements.defaultWalletId.replaceChildren(new Option('Không đặt',''),...data.wallets.filter(wallet=>!wallet.archivedAt).map(wallet=>new Option(wallet.name,wallet.id)));
      showPreferences(data.preferences);
    }
    if (!dirty.has(profile)) showProfile(data.profile);
    renderCategories(data.categories);
    if (content.hidden) {
      content.hidden = false;
      syncTab();
    }
    message(byId('settings-state'));
  } catch (error) {
    if (request!==requestId) return;
    message(byId('settings-state'),error.message,true);
    retry.hidden = false;
  }
}

function categoryPreview() {
  const {icon,kind,name,color,defaultColor} = categoryForm.elements;
  color.disabled = defaultColor.checked;
  byId('settings-category-preview').replaceChildren(financeCategoryIcon(icon.value,kind.value,name.value,color.disabled ? null : color.value),
    document.createTextNode(name.value.trim() || 'Tên danh mục'));
}

function openCategory(category) {
  selectedCategory = category;
  categoryForm.reset();
  const {name,kind,icon,color,defaultColor,hidden} = categoryForm.elements;
  icon.querySelector('[data-legacy]')?.remove();
  if (category?.icon && ![...icon.options].some(option=>option.value===category.icon)) {
    const option = new Option('Biểu tượng đang dùng',category.icon);
    option.dataset.legacy = 'true';
    icon.add(option);
  }
  name.value = category?.name ?? '';
  kind.value = category?.kind ?? (filters.some(control=>control.checked && control.value==='income') ? 'income' : 'expense');
  kind.disabled = Boolean(category);
  icon.value = category?.icon ?? '';
  color.value = category?.color ?? '#39664d';
  defaultColor.checked = !category?.color;
  hidden.checked = Boolean(category?.hiddenAt);
  byId('settings-category-title').textContent = category ? 'Sửa danh mục' : 'Thêm danh mục';
  categoryPreview();
  message(categoryForm.querySelector('.settings-message'));
  categoryDialog.showModal();
}

function categorySaved(text) {
  message(byId('category-status'),text);
  notifyFinanceChanged();
  load();
}

async function toggleCategory(category,control) {
  control.disabled = true;
  try {
    const {name,icon,color,hiddenAt} = category;
    await financeRequest(`${api}/categories/${category.id}`,'PUT',{name,icon,color,hidden:!hiddenAt});
    categorySaved(hiddenAt ? 'Đã hiện lại danh mục.' : 'Đã ẩn danh mục.');
  } catch (error) {
    message(byId('category-status'),error.message,true);
  } finally { control.disabled = false; }
}

function onSave(form,save) {
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (form.dataset.busy==='true') return;
    const data = Object.fromEntries(financeForm(form));
    const status = form.querySelector('.settings-message');
    const controls = [...form.querySelectorAll('button')];
    form.dataset.busy = 'true';
    controls.forEach(control=>{control.disabled=true;});
    message(status,'Đang lưu…');
    try { await save(data,status); }
    catch (error) { message(status,error.fields ? Object.values(error.fields).join(' ') : error.message,true); }
    finally {
      form.dataset.busy = 'false';
      controls.forEach(control=>{control.disabled=false;});
    }
  });
}

preferences.addEventListener('change',()=>{dirty.add(preferences);previews();});
profile.addEventListener('input',()=>dirty.add(profile));
profile.elements.birthDate.addEventListener('input',previewAge);
profile.elements.birthDate.addEventListener('change',previewAge);
profile.elements.usagePurpose.addEventListener('change',togglePurpose);
categoryForm.addEventListener('input',categoryPreview);
byId('category-add').addEventListener('click',()=>openCategory());
byId('category-defaults').addEventListener('click',async event=>{
  const control = event.currentTarget;
  control.disabled = true;
  try {
    await financeRequest(api+'/default-categories','POST',{});
    categorySaved('Đã thêm danh mục mặc định.');
  } catch (error) { message(byId('category-status'),error.message,true); }
  finally { control.disabled = false; }
});
retry.addEventListener('click',load);
categoryDialog.querySelector('[data-close]').addEventListener('click',()=>categoryDialog.close());
categoryDialog.addEventListener('cancel',event=>{if (categoryForm.dataset.busy==='true') event.preventDefault();});

onSave(preferences,async (data,status)=>{
  const value = await financeRequest(api+'/preferences','PUT',{...data,cycleStartDay:Number(data.cycleStartDay)});
  setFinancePreferences(value);
  dirty.delete(preferences);
  showPreferences(value);
  notifyFinanceChanged(value);
  message(status,'Đã lưu tùy chọn.');
});
onSave(profile,async (data,status)=>{
  const {errors} = profileInput(data);
  for (const key of profileFields) {
    message(byId(key+'-error'),errors[key] || '',Boolean(errors[key]));
    if (errors[key]) profile.elements[key].setAttribute('aria-invalid','true');
    else profile.elements[key].removeAttribute('aria-invalid');
  }
  const firstError = Object.keys(errors)[0];
  if (firstError) {
    profile.elements[firstError].focus();
    message(status,'Kiểm tra lại các trường được đánh dấu.',true);
    return;
  }
  const saved = await financeRequest('/api/onboarding/profile','PUT',data);
  dirty.delete(profile);
  document.querySelectorAll('[data-user-name]').forEach(node=>{node.textContent=saved.full_name;});
  document.querySelectorAll('[data-user-initial]').forEach(node=>{node.textContent=[...saved.full_name][0].toLocaleUpperCase('vi-VN');});
  message(status,'Đã lưu hồ sơ.');
});
onSave(password,async data=>{
  await financeRequest(api+'/password','POST',data);
  password.reset();
  window.location.replace('/login?notice=password-reset');
});
onSave(categoryForm,async data=>{
  const id = selectedCategory?.id;
  await financeRequest(api+'/categories'+(id ? '/'+id : ''),id ? 'PUT' : 'POST',{
    name:data.name,kind:data.kind,icon:data.icon || null,color:data.color || null,hidden:categoryForm.elements.hidden.checked,
  });
  categoryDialog.close();
  categorySaved('Đã lưu danh mục.');
});
onFinanceSession(load);
