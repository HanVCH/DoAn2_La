import { isFinanceDate, localFinanceDate } from './transaction-policy.mjs';

const pair = value=>String(value).padStart(2,'0');
const isMonth = input=>input.hasAttribute('data-month');
const isDate = input=>input.matches('[data-date],[data-month]');
let moneyStyle = 'dots';

const moneySeparators = {
  dots:{group:'.',decimal:','},
  commas:{group:',',decimal:'.'},
};

function moneyRaw(input,style=moneyStyle) {
  const {group,decimal} = moneySeparators[style];
  const raw = input.value.replaceAll(group,'');
  return input.dataset.money==='decimal' ? raw.replace(decimal,'.') : raw;
}

export function displayDate(iso) {
  const [year,month,day] = iso.split('-');
  return day ? `${day}/${month}/${year.slice(-2)}` : `${month}/${year.slice(-2)}`;
}

function isoDate(input) {
  const raw = input.value.trim();
  if (!raw) return '';
  if (input.dataset.iso && raw===displayDate(input.dataset.iso)) return input.dataset.iso;
  const match = raw.match(isMonth(input) ? /^(\d{1,2})\/(\d{2}|\d{4})$/ : /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!match) return null;
  const year = match.at(-1);
  const fullYear = year.length===4 ? year : (Number(year)>=70 ? '19' : '20')+year;
  const prefix = `${fullYear}-${pair(match[isMonth(input) ? 1 : 2])}`;
  return isMonth(input) ? prefix : `${prefix}-${pair(match[1])}`;
}

function validationDate(input) {
  const iso = isoDate(input);
  const saved = iso && iso===input.dataset.savedIso;
  const valid = iso==='' || (iso && isFinanceDate(isMonth(input) ? iso+'-01' : iso)
    && (saved || ((!input.min || iso>=input.min) && (!input.max || iso<=input.max))));
  input.setCustomValidity(valid ? '' : `Nhập ${isMonth(input) ? 'tháng theo mm/yy' : 'ngày theo dd/mm/yy'} hợp lệ.`);
  return valid ? iso : null;
}

export function fieldValue(input) {
  if (isDate(input)) return validationDate(input) ?? input.value;
  if (input.hasAttribute('data-money')) return moneyRaw(input);
  return input.value;
}

function groupMoney(raw,allowDecimal) {
  const match = raw.match(allowDecimal ? /^(-?)(\d*)(\.\d*)?$/ : /^(-?)(\d*)$/);
  if (!match) return null;
  const {group,decimal} = moneySeparators[moneyStyle];
  return match[1]+match[2].replace(/\B(?=(\d{3})+(?!\d))/g,group)+(match[3] ? decimal+match[3].slice(1) : '');
}

export function setMoneyInputStyle(style) {
  const next = style==='commas' ? 'commas' : 'dots';
  if (next===moneyStyle) return;
  const previous = moneyStyle;
  moneyStyle = next;
  for (const input of document.querySelectorAll('[data-money]')) {
    const formatted = groupMoney(moneyRaw(input,previous),input.dataset.money==='decimal');
    if (formatted!==null) input.value=formatted;
  }
}

export function setFieldValue(input,value) {
  if (isDate(input)) {
    input.dataset.iso = value;
    if (value) input.dataset.savedIso=value;
    else delete input.dataset.savedIso;
    input.value = value ? displayDate(value) : '';
    validationDate(input);
  } else if (input.hasAttribute('data-money')) {
    input.value = groupMoney(value,input.dataset.money==='decimal') ?? value;
  } else input.value = value;
}

export function financeForm(form) {
  const data = new FormData(form);
  for (const input of form.querySelectorAll('[data-date],[data-month],[data-money]')) {
    if (data.has(input.name)) data.set(input.name,fieldValue(input));
  }
  return data;
}

export function setYearValue(input,value) { input.value=value; }

function dateBounds(input) {
  const birthday=input.autocomplete==='bday', today=localFinanceDate();
  input.min ||= birthday ? `${Number(today.slice(0,4))-120}-01-01` : `1000-01${isMonth(input) ? '' : '-01'}`;
  input.max ||= birthday ? today : `9999-12${isMonth(input) ? '' : '-31'}`;
}

function pickerSelect(label,count) {
  const select = document.createElement('select');
  select.setAttribute('aria-label',label);
  if (count) for (let value=1;value<=count;value++) select.add(new Option(pair(value),pair(value)));
  return select;
}

function datePicker(input) {
  dateBounds(input);
  const wrapper = document.createElement('span');
  wrapper.className = 'finance-date-field';
  input.before(wrapper);
  wrapper.append(input);
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.textContent = 'Chọn';
  trigger.setAttribute('aria-label',isMonth(input) ? 'Chọn tháng và năm' : 'Chọn ngày, tháng và năm');
  trigger.setAttribute('aria-expanded','false');
  wrapper.append(trigger);
  const panel = document.createElement('span');
  panel.className = 'finance-date-picker';
  panel.hidden = true;
  wrapper.append(panel);
  const month = pickerSelect('Tháng',12), year = document.createElement('input');
  year.type='number';year.inputMode='numeric';year.placeholder='Nhập năm';year.step='1';year.required=true;year.disabled=true;
  year.min=input.min.slice(0,4);year.max=input.max.slice(0,4);year.setAttribute('aria-label','Năm');
  const day = isMonth(input) ? null : pickerSelect('Ngày',31);
  if (day) panel.append(day);
  panel.append(month,year);
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.textContent = 'Áp dụng';
  panel.append(apply);
  function updateDays() {
    if (!day || !year.value || !year.validity.valid) return;
    const chosenYear=Number(year.value);
    const max = new Date(Date.UTC(chosenYear,Number(month.value),0)).getUTCDate();
    for (const option of day.options) option.disabled = Number(option.value)>max;
    if (Number(day.value)>max) day.value = pair(max);
  }
  trigger.addEventListener('click',()=>{
    if (input.disabled || input.readOnly) return;
    panel.hidden = !panel.hidden;
    year.disabled=panel.hidden;
    trigger.setAttribute('aria-expanded',String(!panel.hidden));
    if (panel.hidden) return;
    const right = Math.min(window.innerWidth,wrapper.closest('dialog')?.getBoundingClientRect().right ?? window.innerWidth)-12;
    panel.style.left = `${Math.min(0,right-wrapper.getBoundingClientRect().left-panel.offsetWidth)}px`;
    const [yy,mm,dd] = (validationDate(input) || localFinanceDate()).split('-');
    setYearValue(year,yy);
    month.value = mm;
    if (day) day.value = dd;
    updateDays();
    (day ?? month).focus();
  });
  for (const control of [year,month]) control.addEventListener('change',updateDays);
  year.addEventListener('input',updateDays);
  apply.addEventListener('click',()=>{
    if (!year.reportValidity()) return;
    setFieldValue(input,`${Number(year.value)}-${month.value}${day ? '-'+day.value : ''}`);
    panel.hidden = true;
    year.disabled=true;
    trigger.setAttribute('aria-expanded','false');
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
    input.focus();
  });
  year.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();apply.click();}});
  wrapper.addEventListener('focusout',event=>{
    if (wrapper.contains(event.relatedTarget)) return;
    panel.hidden = true;
    year.disabled=true;
    trigger.setAttribute('aria-expanded','false');
  });
  input.addEventListener('input',()=>validationDate(input));
  input.addEventListener('change',()=>{
    const value = validationDate(input);
    if (value!==null) setFieldValue(input,value);
  });
}

for (const input of document.querySelectorAll('[data-date],[data-month]')) datePicker(input);
for (const input of document.querySelectorAll('input[data-year]')) {
  input.inputMode='numeric';input.step='1';input.placeholder='Nhập năm';
}
function formatMoneyInput(input) {
  const {group} = moneySeparators[moneyStyle];
  const before=input.value;
  const start=input.selectionStart ?? before.length, end=input.selectionEnd ?? start;
  const direction=input.selectionDirection;
  const raw=moneyRaw(input);
  // Typing after a prefilled zero should start the amount, not create "01.000".
  const normalized=raw.replace(/^(-?)0+(?=\d)/,'$1');
  const removed=raw.length-normalized.length;
  const signLength=raw.startsWith('-') ? 1 : 0;
  const formatted=groupMoney(normalized,input.dataset.money==='decimal');
  if(formatted===null || formatted===before)return;
  function positionAt(position) {
    const rawOffset=before.slice(0,position).replaceAll(group,'').length;
    const offset=rawOffset-Math.min(removed,Math.max(0,rawOffset-signLength));
    let index=0,characters=0;
    while(index<formatted.length && characters<offset)if(formatted[index++]!==group)characters++;
    if(before[position-1]===group && formatted[index]===group)index++;
    return index;
  }
  input.value=formatted;
  input.setSelectionRange(positionAt(start),positionAt(end),direction);
}
for (const input of document.querySelectorAll('[data-money]')) {
  let composing=false;
  input.addEventListener('compositionstart',()=>{composing=true;});
  input.addEventListener('compositionend',()=>{composing=false;formatMoneyInput(input);});
  input.addEventListener('beforeinput',event=>{
    if(composing || event.isComposing || input.selectionStart!==input.selectionEnd)return;
    const {group} = moneySeparators[moneyStyle];
    const position=input.selectionStart;
    let from,to;
    if(event.inputType==='deleteContentBackward' && position>1 && input.value[position-1]===group) { from=position-2;to=position; }
    if(event.inputType==='deleteContentForward' && input.value[position]===group && position+1<input.value.length) { from=position;to=position+2; }
    if(from===undefined)return;
    event.preventDefault();input.setRangeText('',from,to,'end');
    input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:event.inputType}));
  });
  input.addEventListener('input',event=>{
    if(!composing && !event.isComposing)formatMoneyInput(input);
  });
}
document.addEventListener('reset',event=>{
  for (const input of event.target.querySelectorAll('[data-date],[data-month]')) {
    delete input.dataset.iso;
    delete input.dataset.savedIso;
    input.setCustomValidity('');
  }
});
