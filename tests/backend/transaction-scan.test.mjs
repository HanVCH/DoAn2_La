import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTransactionImageText } from '../../shared/transaction-scan.mjs';

const parse = text=>parseTransactionImageText(text,{today:'2026-12-21'});

test('a receipt prioritizes the VND amount to pay over subtotal, tax and cash received',()=>{
  const result = parse(`HÓA ĐƠN NHÀ HÀNG
Ngày: 05/12/2026
Tổng tiền hàng: 170.000
VAT: 15.000
Tổng thanh toán:
185.000 ₫
Tiền khách đưa: 200.000
Tiền thừa: 15.000`);
  assert.equal(result.amount,'185000');
  assert.equal(result.date,'2026-12-05');
  assert.equal(result.kind,'expense');
  assert.equal(result.categoryKey,'food');
});

test('a bank image separates debit and ledger amount from the fee and remaining balance',()=>{
  const result = parse(`Ghi nợ
Thời gian giao dịch: 03/12/2026 09:52:31
Số tiền giao dịch: -1,250,000.00 VND
Phí giao dịch: 2.200 VND
Số dư: 8.920.000 VND
Chuyển khoản
Nội dung: Mua vé tàu`);
  assert.equal(result.amount,'1250000');
  assert.equal(result.kind,'expense');
  assert.equal(result.date,'2026-12-03');
  assert.equal(result.paymentMethod,'BANK_TRANSFER');
  assert.equal(result.note,'Mua vé tàu');
  assert.equal(parse('Tiền vào: +250 000 VND').kind,'income');
});

test('does not guess ambiguous, foreign-currency, invalid, or incomplete transactions',()=>{
  assert.equal(parse('Tổng thanh toán: 95.000\nTổng thanh toán: 120.000').ambiguousAmount,true);
  assert.equal(parse('Số dư: 1.200.000 VND').amount,null);
  assert.equal(parse('Amount: 19.95 USD').amount,null);
  assert.equal(parse('Amount: 100 USD').amount,null);
  assert.equal(parse('Ngày giao dịch: 31/02/2026').date,null);
  assert.equal(parse('Ngày giao dịch: 24/12/2026').date,null);
  assert.equal(parse('Ngày in: 21/12/2026\nNgày giao dịch: 31/02/2026').date,null);
  assert.equal(parse('Ngày giao dịch:\n05/12/2026').date,'2026-12-05');
  assert.equal(parse('Số tiền chuyển khoản: 500.000 VND').amount,'500000');
  assert.equal(parse('Giao dịch đang xử lý\nSố tiền: 185.000 VND').blocked,true);
});
