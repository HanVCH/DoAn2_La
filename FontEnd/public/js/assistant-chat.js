import { element, financeDate, financeRequest, vnd } from './finance-api.js';

const widget = document.querySelector('#assistant-chat');
const launcher = widget.querySelector('.assistant-launcher');
const panel = widget.querySelector('#assistant-panel');
const title = widget.querySelector('#assistant-title');
const thread = widget.querySelector('.assistant-thread');
const messages = widget.querySelector('.assistant-messages');
const form = widget.querySelector('.assistant-form');
const input = widget.querySelector('#assistant-question');
const loading = widget.querySelector('.assistant-loading');
const failure = widget.querySelector('[data-assistant-error]');
const retry = widget.querySelector('.assistant-retry');
const suggestions = widget.querySelectorAll('.assistant-suggestions button');
let pending = false;
let lastQuestion = '';
let sessionVersion = 0;

function scrollLatest() {
  if (!panel.inert) thread.scrollTop=thread.scrollHeight;
}

function setOpen(open,{focus=true}={}) {
  if (!open && focus) launcher.focus({preventScroll:true});
  panel.inert=!open;
  panel.setAttribute('aria-hidden',String(!open));
  launcher.setAttribute('aria-expanded',String(open));
  launcher.setAttribute('aria-label',open ? 'Thu gọn Trợ lý LÁ' : 'Mở Trợ lý LÁ');
  widget.classList.toggle('is-open',open);
  if (open) {
    launcher.classList.remove('is-settling');
    if (focus) title.focus({preventScroll:true});
    scrollLatest();
  } else {
    launcher.classList.add('is-settling');
  }
}

function addMessage(className) {
  const message=element('div',undefined,`assistant-message ${className}`);
  messages.append(message);
  if (messages.children.length>24) messages.firstElementChild.remove();
  return message;
}

function stat(label,value) {
  const row=element('div',undefined,'assistant-stat');
  row.append(element('dt',label),element('dd',value));
  return row;
}

function renderCard(card,link) {
  const view=element('div',undefined,'assistant-result');
  if (card.type==='cashflow') {
    view.dataset.net=BigInt(card.net)<0n?'deficit':'nonnegative';
    view.append(element('div','Thu trừ chi','assistant-card-title'),
      element('strong',(BigInt(card.net)>0n?'+':'')+vnd(card.net),'assistant-net'),
      element('p',`${financeDate(card.from)} – ${financeDate(card.to)}`,'assistant-period'));
    const stats=element('dl');
    stats.append(stat('Tổng thu',vnd(card.income)),stat('Tổng chi',vnd(card.expense)));
    view.append(stats);
  } else if (card.type==='budgets') {
    view.append(element('div',`Ngân sách tháng ${financeDate(card.month)}`,'assistant-card-title'));
    const stats=element('dl');
    for (const item of card.items) {
      const remaining=BigInt(item.remaining);
      const value=item.status==='exhausted' ? 'Đã dùng hết' : remaining<0n ? `Vượt ${vnd(-remaining)}` : `Còn lại ${vnd(remaining)}`;
      stats.append(stat(item.category,value));
    }
    view.append(stats);
  } else if (card.type==='goals') {
    view.append(element('div','Tiến độ tiết kiệm','assistant-card-title'));
    const stats=element('dl');
    for (const item of card.items) stats.append(stat(item.name,`${vnd(item.savedAmount)} / ${vnd(item.targetAmount)}`));
    view.append(stats);
  } else if (card.type==='wallets') {
    view.append(element('div','Tổng số dư','assistant-card-title'),element('strong',vnd(card.net),'assistant-net'));
    const stats=element('dl');
    if (card.debt) stats.append(stat('Dư nợ',vnd(card.debt)));
    for (const item of card.items) stats.append(stat(item.name,(item.kind==='credit' ? 'Dư nợ ' : '')+vnd(item.balance)));
    view.append(stats);
  } else if (card.type==='recent') {
    view.append(element('div','Giao dịch gần đây','assistant-card-title'));
    const stats=element('dl');
    for (const item of card.items) {
      const income=item.kind==='income';
      const row=stat(item.note || item.category,(income ? '+' : '−')+vnd(item.amount));
      const detail=`${financeDate(item.date)} · ${income ? 'Thu' : 'Chi'}${item.note ? ' · '+item.category : ''}`;
      row.querySelector('dt').append(element('small',detail,'assistant-stat-detail'));
      stats.append(row);
    }
    view.append(stats);
  }
  if (link) view.append(link);
  return view;
}

function showAnswer(reply) {
  const message=addMessage('from-assistant');
  message.append(element('p',reply.answer,'assistant-bubble'));
  let link;
  if (reply.action?.href?.startsWith('/') && new URL(reply.action.href,location.origin).origin===location.origin) {
    link=element('a',reply.action.label+' →','assistant-link');
    link.href=reply.action.href;
  }
  if (reply.card && (reply.card.type==='cashflow' || reply.card.items?.length || reply.card.debt)) message.append(renderCard(reply.card,link));
  else if (link) message.append(link);
  scrollLatest();
}

function showFailure(text='') {
  failure.textContent=text;
  failure.hidden=!text;
  retry.hidden=!text;
}

async function send(question,{repeat=false}={}) {
  question=question.trim();
  if (!question || pending || panel.inert || document.body.dataset.sessionState!=='ready') return;
  const version=sessionVersion;
  if (!repeat) addMessage('from-user').append(element('p',question,'assistant-bubble'));
  lastQuestion=question;
  input.value='';
  showFailure();
  pending=true;
  loading.hidden=false;
  form.querySelector('button').disabled=true;
  for (const button of suggestions) button.disabled=true;
  scrollLatest();
  try {
    const reply=await financeRequest('/api/support/assistant','POST',{message:question});
    if (version===sessionVersion) showAnswer(reply);
  } catch (error) {
    if (version===sessionVersion) showFailure(error.message || 'Chưa thể lấy câu trả lời. Bạn có thể thử lại.');
  } finally {
    pending=false;
    loading.hidden=true;
    form.querySelector('button').disabled=false;
    for (const button of suggestions) button.disabled=false;
  }
}

launcher.addEventListener('click',()=>setOpen(panel.inert));
launcher.addEventListener('animationend',event=>{
  if (event.animationName==='assistant-sway') launcher.classList.remove('is-settling');
});
widget.querySelector('[data-assistant-close]').addEventListener('click',()=>setOpen(false));
widget.addEventListener('keydown',event=>{
  if (event.key==='Escape' && !panel.inert) {
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
  }
});
form.addEventListener('submit',event=>{event.preventDefault();send(input.value);});
for (const button of suggestions) button.addEventListener('click',()=>send(button.textContent));
retry.addEventListener('click',()=>send(lastQuestion,{repeat:true}));
document.addEventListener('la:logout',()=>{
  sessionVersion++;
  messages.replaceChildren();
  lastQuestion='';
  input.value='';
  showFailure();
  setOpen(false,{focus:false});
});

const viewport=window.visualViewport;
function fitViewport() {
  if (!viewport || viewport.scale!==1) return;
  widget.style.setProperty('--assistant-height',`${viewport.height}px`);
  widget.style.setProperty('--assistant-keyboard',`${Math.max(0,innerHeight-viewport.height-viewport.offsetTop)}px`);
  scrollLatest();
}
viewport?.addEventListener('resize',fitViewport);
viewport?.addEventListener('scroll',fitViewport);
fitViewport();
