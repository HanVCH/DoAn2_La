import { isFinanceDate } from './transaction-policy.mjs';

export const obligationLabels = {
  borrow:'Đi vay',
  lend:'Cho mượn',
  installment:'Trả góp',
  recurring:'Phí định kỳ',
};

export const isLoan = kind => kind==='borrow' || kind==='lend';
export const isObligationDueDate = (kind,value) => isFinanceDate(value) || (kind==='lend' && value===null);
export const canArchiveObligation = item => item.status==='paid' || (item.kind==='recurring' && item.status==='stopped');

export function obligationRemaining(item) {
  if (isLoan(item.kind)) return BigInt(item.amount)-BigInt(item.paidAmount);
  if (item.kind==='installment') return BigInt(item.amount)*BigInt(item.installments-item.paymentCount);
  return null;
}

export function obligationDueDate(firstDue,index) {
  const [year,month,day]=firstDue.split('-').map(Number);
  const date=new Date(Date.UTC(year,month+index,0));
  date.setUTCDate(Math.min(day,date.getUTCDate()));
  const value=date.toISOString().slice(0,10);
  return isFinanceDate(value) ? value : null;
}

export function recurringSchedule(firstDue,periods=null,lastDue=null) {
  if (!isFinanceDate(firstDue) || (periods!==null && lastDue!==null)) return null;
  if (periods!==null) {
    if (!Number.isSafeInteger(periods) || periods<1 || periods>108000) return null;
    const finalDue=obligationDueDate(firstDue,periods-1);
    return finalDue ? {totalPeriods:periods,finalDue} : null;
  }
  if (lastDue===null) return {totalPeriods:null,finalDue:null};
  if (!isFinanceDate(lastDue) || lastDue<firstDue) return null;
  const [firstYear,firstMonth]=firstDue.split('-').map(Number);
  const [lastYear,lastMonth]=lastDue.split('-').map(Number);
  const totalPeriods=(lastYear-firstYear)*12+lastMonth-firstMonth+1;
  return totalPeriods>1 || lastDue===firstDue ? {totalPeriods,finalDue:lastDue} : null;
}

export function obligationSummary(item,today) {
  const loan=isLoan(item.kind);
  const schedule=item.kind==='recurring' ? recurringSchedule(item.firstDue,item.recurringPeriods,item.lastDue) : null;
  const totalPeriods=schedule?.totalPeriods ?? (item.kind==='installment' ? item.installments : null);
  const periodsRemaining=totalPeriods===null ? null : Math.max(0,totalPeriods-item.paymentCount);
  const remaining=obligationRemaining(item);
  const due=remaining===0n || periodsRemaining===0 ? null :
    loan ? item.firstDue : periodsRemaining===1 && schedule?.finalDue ? schedule.finalDue : obligationDueDate(item.firstDue,item.paymentCount);
  const nextDue=item.stoppedAt || item.archivedAt ? null : due;
  const days=nextDue ? (Date.parse(nextDue)-Date.parse(today))/86_400_000 : null;
  const hasOpenPeriod=loan ? remaining>0n : Boolean(due);
  const canPay=!item.archivedAt && !item.stoppedAt && hasOpenPeriod;
  const canDelete=!item.openingWalletId && item.paymentCount===0;
  const status=!hasOpenPeriod ? 'paid' : item.stoppedAt ? 'stopped' : !nextDue ? 'undated' : days<0 ? 'overdue' : days<=7 ? 'soon' : 'scheduled';
  return {...item,remaining:remaining?.toString() ?? null,totalPeriods,periodsRemaining,finalDue:schedule?.finalDue ?? null,nextDue,canPay,canDelete,status};
}
