import { isFinanceDate, isVnd, localFinanceDate } from './transaction-policy.mjs';

const fold = value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replaceAll('đ','d');
const label = /^(?:so tien giao dich|so tien (?:da )?(?:chuyen(?: khoan)?|nhan(?: duoc)?|thanh toan)|tong (?:so tien |tien )?(?:phai tra|can thanh toan|thanh toan|cong|tien)|(?:tien )?phai (?:tra|thanh toan)|ghi (?:no|co)|tien (?:vao|ra)|grand total|(?:total|amount) (?:paid|due)|transaction amount|so tien|amount|total)\b\s*[:=]?\s*/;
const ignore = /^(?:tong tam tinh|tam tinh|tong tien (?:hang|truoc|sau (?:thue|giam))|tong cong (?:truoc|tien hang)|subtotal|sub total|so du|balance|phi giao dich|transaction fee|tien (?:khach (?:dua|tra)|thua|tra lai)|giam gia|discount|thue|vat)\b/;
const money = /^\s*([+−-]?)\s*(?:vnd\s*)?(\d+(?:(?:[.,]\d+)|(?: \d{3}(?!\d)))*)\s*(vnd|d\b|₫)?/;
const failure = /(?:giao dich|chuyen tien|thanh toan)\s+(?:khong thanh cong|that bai|bi huy|da huy|dang xu ly|cho xu ly)|(?:trang thai|status)\s*[:=]?\s*(?:that bai|khong thanh cong|dang xu ly|cho xu ly|da huy|pending|failed|cancelled)|transaction (?:failed|pending|cancelled)/;
const datePattern = /\b(?:(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})|(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2}))\b/g;
const transactionDateLabel = /\b(?:ngay giao dich|thoi gian giao dich|transaction (?:date|time)|ngay thanh toan|payment date)\b/;

function readAmount(value) {
  const match = money.exec(value);
  if (!match || /^[\d./,]|^(?:usd|eur|jpy|cny|krw|thb)\b/.test(value.slice(match[0].length).trim()) || /[$€£¥]/.test(value)) return null;
  if (value.slice(match[0].length).trim() && !match[3]) return null;
  // VND uses whole units; allow a trailing .00 or ,00 without treating it as thousands.
  const amount = match[2].replace(/[.,]00$/,'');
  const grouped = /^(?:\d+|\d{1,3}([., ])\d{3}(?:\1\d{3})*)$/.test(amount);
  if (!grouped) return null;
  const digits = amount.replace(/[., ]/g,'').replace(/^0+(?=\d)/,'');
  return isVnd(digits) && digits!=='0' ? { amount:digits, sign:match[1] } : null;
}

function choose(candidates) {
  if (!candidates.length) return {value:null,ambiguous:false};
  const rank = Math.max(...candidates.map(item=>item.rank));
  const best = candidates.filter(item=>item.rank===rank);
  return new Set(best.map(item=>item.value)).size===1
    ? {value:best[0].value,sign:best.every(item=>item.sign===best[0].sign)?best[0].sign:'',ambiguous:false}
    : {value:null,ambiguous:true};
}

export function parseTransactionImageText(text,{today=localFinanceDate()}={}) {
  const lines = text.normalize('NFKC').split(/\r?\n/).map(line=>line.replace(/[^\S\n]+/g,' ').trim()).filter(Boolean).slice(0,200);
  const normalized = lines.map(fold);
  const document = normalized.join(' ');
  if (failure.test(document)) return {blocked:true};

  const amounts = [], dates = [];
  for (const [index,line] of normalized.entries()) {
    const prefix = line.match(label);
    if (prefix && !ignore.test(line)) {
      const remainder = line.slice(prefix[0].length).trim();
      const result = readAmount(remainder || normalized[index+1] || '');
      const rank = /thanh toan|phai tra|total paid|amount paid|amount due/.test(prefix[0]) ? 3
        : /^(so tien|amount)\s*[:=]?\s*$/.test(prefix[0]) ? 1 : 2;
      if (result) amounts.push({value:result.amount,sign:result.sign,rank});
    }

    if (/^(?:ngay het han|han thanh toan|den han|due date|expiry|so tai khoan|ma (?:giao dich|hoa don))\b/.test(line)) continue;
    const rank = transactionDateLabel.test(line) ? 2 : 1;
    const dateLine = rank===2 && !/\d/.test(line) && /^\d/.test(normalized[index+1] || '') ? normalized[index+1] : line;
    for (const match of dateLine.matchAll(datePattern)) {
      const [,isoYear,isoMonth,isoDay,d,m,y] = match;
      const year = isoYear || (y.length===2 ? '20'+y : y);
      const value = [year,(isoMonth||m).padStart(2,'0'),(isoDay||d).padStart(2,'0')].join('-');
      if (isFinanceDate(value) && value<=today) dates.push({value,rank});
    }
  }
  const amount = choose(amounts);
  const date = choose(normalized.some(line=>transactionDateLabel.test(line)) ? dates.filter(item=>item.rank===2) : dates);
  const kind = /\b(?:tien vao|ghi co|nhan tien|tien nhan|incoming transfer|credit amount)\b/.test(document) || amount.sign==='+' ? 'income'
    : /\b(?:tien ra|ghi no|hoa don|chuyen tien thanh cong|thanh toan thanh cong|outgoing transfer|debit amount)\b/.test(document) || ['-','−'].includes(amount.sign) ? 'expense' : null;
  const cash = /\b(?:tien mat|paid in cash|payment method:\s*cash)\b/.test(document);
  const transfer = /\b(?:chuyen khoan|chuyen tien thanh cong|bank transfer)\b/.test(document);
  const paymentMethod = cash===transfer ? null : cash ? 'CASH' : 'BANK_TRANSFER';
  const noteIndex = normalized.findIndex(line=>/^(?:noi dung(?: giao dich| chuyen tien)?|mo ta|ghi chu|description|memo)\s*:/.test(line));
  const note = noteIndex<0 ? null : lines[noteIndex].slice(lines[noteIndex].indexOf(':')+1).trim().slice(0,500) || null;
  const categoryKey = kind==='income' && /\b(?:luong|payroll|salary)\b/.test(document) ? 'salary'
    : kind==='expense' && /\b(?:quan an|nha hang|ca phe|restaurant|coffee)\b/.test(document) ? 'food'
    : kind==='expense' && /\b(?:do xang|cua hang xang dau|gui xe|parking)\b/.test(document) ? 'travel' : null;
  return {amount:amount.value,date:date.value,kind,paymentMethod,note,categoryKey,
    ambiguousAmount:amount.ambiguous,ambiguousDate:date.ambiguous,blocked:false};
}
