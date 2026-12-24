import { obligationRemaining } from '../../shared/obligation-policy.mjs';
import { localFinanceDate } from '../../shared/transaction-policy.mjs';

export function summarizeObligationBalances(items) {
  const totals={borrow:0n,installment:0n,receivable:0n};
  for (const item of items) {
    if (item.kind==='recurring') continue;
    const remaining=obligationRemaining(item);
    totals[item.kind==='lend' ? 'receivable' : item.kind]+=remaining;
  }
  return Object.fromEntries(Object.entries(totals).map(([key,value])=>[key,value.toString()]));
}

export async function obligationBalances(db,user,{asOf}={}) {
  const historical=Boolean(asOf && asOf<localFinanceDate());
  const rows=await db.execute(`SELECT o.kind,o.amount,o.installments,COALESCE(p.paymentCount,0) AS paymentCount,
    CAST(COALESCE(p.paidAmount,0) AS CHAR) AS paidAmount
    FROM finance_obligations o
    LEFT JOIN (
      SELECT obligation_id,COUNT(*) AS paymentCount,SUM(amount) AS paidAmount
      FROM finance_obligation_payments WHERE user_id=?${historical ? ' AND paid_on<=?' : ''} GROUP BY obligation_id
    ) p ON p.obligation_id=o.id
    WHERE o.user_id=? AND o.deleted_at IS NULL AND o.kind IN ('borrow','lend','installment')
    ${historical ? `AND (o.recorded_on<=? OR p.obligation_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM finance_wallet_movements m WHERE m.user_id=o.user_id AND m.operation_key=o.request_key
        AND m.wallet_id=o.opening_wallet_id AND m.kind='obligation' AND m.movement_date<=?
    ))` : ''}`,historical ? [user,asOf,user,asOf,asOf] : [user,user]);
  return summarizeObligationBalances(rows);
}
