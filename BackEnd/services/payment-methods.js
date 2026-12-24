import { ApiError } from '../middleware/errors.js';
import { isFinanceId } from '../../shared/transaction-policy.mjs';

export const methodByKind={cash:'CASH',bank:'BANK_TRANSFER',ewallet:'E_WALLET',credit:'CREDIT_CARD'};
export const paymentMethods=Object.values(methodByKind);
export const paymentMethodSql="COALESCE(t.payment_method,CASE w.kind WHEN 'bank' THEN 'BANK_TRANSFER' WHEN 'ewallet' THEN 'E_WALLET' WHEN 'credit' THEN 'CREDIT_CARD' ELSE 'CASH' END)";
export const validRequestId=value=>typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);

export function transactionScope({walletId,paymentMethod}={}) {
  const conditions=[],parameters=[];
  if(walletId!==undefined && walletId!=='') {
    if(!isFinanceId(walletId))throw new ApiError(400,'FINANCE_INVALID','Chọn ví hợp lệ.');
    conditions.push('t.wallet_id=?');parameters.push(walletId);
  }
  if(paymentMethod!==undefined && paymentMethod!=='') {
    if(!paymentMethods.includes(paymentMethod))throw new ApiError(400,'FINANCE_INVALID','Chọn hình thức thanh toán hợp lệ.');
    conditions.push(`${paymentMethodSql}=?`);parameters.push(paymentMethod);
  }
  return {sql:conditions.length?' AND '+conditions.join(' AND '):'',parameters};
}
