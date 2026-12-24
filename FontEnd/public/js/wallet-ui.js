import { element, vnd } from './finance-api.js';
export const methodByKind={cash:'CASH',bank:'BANK_TRANSFER',ewallet:'E_WALLET',credit:'CREDIT_CARD'};
export const methodLabels={CASH:'Tiền mặt',BANK_TRANSFER:'Chuyển khoản',E_WALLET:'Ví điện tử',CREDIT_CARD:'Thẻ tín dụng'};
export const walletLabels={cash:'Tiền mặt',bank:'Ví tài khoản',ewallet:'Ví điện tử',credit:'Thẻ tín dụng'};
export const debtLabels={credit:'Dư nợ thẻ',borrow:'Tiền vay còn phải trả',installment:'Trả góp còn phải trả',receivable:'Còn phải thu'};
export function renderAllocation(container,items){
  if(!container)return;
  const total=items.reduce((sum,item)=>sum+(BigInt(item.balance)>0n?BigInt(item.balance):0n),0n);
  let cursor=0;const colors=['#3d7156','#75a58b','#c5d9b4'];
  const slices=items.map((item,index)=>{
    const start=cursor;cursor+=total&&BigInt(item.balance)>0n?Number(BigInt(item.balance)*10000n/total)/100:0;
    return `${colors[index]} ${start}% ${cursor}%`;
  });
  const chart=element('div',undefined,'asset-donut');chart.style.background=total?`conic-gradient(${slices.join(',')})`:'#e7eee5';
  chart.setAttribute('role','img');chart.setAttribute('aria-label',items.map(item=>`${item.label}: ${vnd(item.balance)}`).join(', '));
  const list=element('dl',undefined,'asset-values');
  items.forEach((item,index)=>{
    const row=element('div');row.style.borderLeftColor=colors[index];
    row.append(element('dt',item.label),element('dd',vnd(item.balance)),element('small',`Khả dụng ${vnd(item.available)} · Đã dành ${vnd(item.reserved)}`));list.append(row);
  });
  container.replaceChildren(chart,list);
}
