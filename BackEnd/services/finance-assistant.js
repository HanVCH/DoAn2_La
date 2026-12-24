import { financeCycle, financeMonthOffset, financePeriodEnd, isFinanceDate, localFinanceDate } from '../../shared/transaction-policy.mjs';
import { getBudgetPeriod } from './budgets.js';
import { readPreferences } from './preferences.js';
import { listGoals } from '../routes/goals.js';
import { listWallets, walletPosition } from './wallets.js';

const normalize = value => value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replaceAll('đ','d').replace(/\s+/g,' ').trim();

const guides = [
  [/quet|hoa don|anh giao dich/, 'Trong Giao dịch, chọn Thêm giao dịch → Quét giao dịch. Chọn ảnh, kiểm tra số tiền và ngày đã điền, chọn ví rồi bấm Lưu.', 'transactions', 'Mở Giao dịch'],
  [/chuyen tien|chuyen vi/, 'Trong Ví của tôi, chọn Chuyển tiền giữa các ví, chọn ví nguồn và ví đích rồi kiểm tra số tiền trước khi xác nhận.', 'wallets', 'Mở Ví của tôi'],
  [/tao vi|them vi|so du|vi cua toi|du no/, 'Trong Ví của tôi, chọn Thêm ví để ghi số dư ban đầu. Để sửa số dư của một ví đã có, dùng Điều chỉnh số dư trên thẻ ví đó.', 'wallets', 'Mở Ví của tôi'],
  [/ngan sach|han muc/, 'Trong Ngân sách, chọn Tạo ngân sách, đặt hạn mức cho danh mục chi và chọn ngưỡng cảnh báo để theo dõi.', 'budgets', 'Mở Ngân sách'],
  [/muc tieu|tiet kiem|(?:^| )hu(?: |$)/, 'Trong Mục tiêu, tạo hũ rồi chọn Thêm tiền vào hũ. Bạn có thể chọn ví nguồn và xem lại các khoản góp ở Lịch sử đóng góp.', 'goals', 'Mở Mục tiêu'],
  [/bao cao|bieu do/, 'Trong Báo cáo, chọn tháng và năm. Bạn có thể lọc thêm theo ví và hình thức thanh toán để xem số liệu chi tiết.', 'reports', 'Mở Báo cáo'],
  [/giao dich|thu chi|khoan thu|khoan chi/, 'Trong Giao dịch, chọn Thêm giao dịch, nhập khoản thu hoặc chi, chọn danh mục và ví rồi bấm Lưu.', 'transactions', 'Mở Giao dịch'],
  [/cai dat|sao luu|dinh dang|ho so|mat khau/, 'Trong Cài đặt, mở tab phù hợp để chỉnh tùy chọn, hồ sơ, đổi mật khẩu hoặc tải bản sao dữ liệu.', 'settings', 'Mở Cài đặt'],
];
const paths = {transactions:'/transactions',wallets:'/wallets',budgets:'/budgets',goals:'/goals',reports:'/reports',settings:'/settings'};
const action = (page,label,month) => ({label,href:paths[page]+(month ? '?month='+month : '')});
const clarification = {answer:'Bạn có thể xem nhanh thu chi, giao dịch gần đây, số dư các ví, ngân sách sắp vượt và tiến độ tiết kiệm. Bạn cũng có thể hỏi cách dùng một chức năng của LÁ.'};

function selectMonth(question, current) {
  if (/\bthang truoc\b|\bky truoc\b/.test(question)) return financeMonthOffset(current,-1);
  const match = question.match(/\bthang\s+(\d{1,2})(?:\s*(?:\/|-|nam\s+)\s*(\d{4}|\d{2}))?\b/);
  if (!match) return current;
  const [,month,year] = match;
  const fullYear = !year ? current.slice(0,4) : year.length===2 ? '20'+year : year;
  return `${fullYear}-${month.padStart(2,'0')}`;
}

function validMonth(month,current) {
  return isFinanceDate(month+'-01') && month<=current;
}

async function cashflow(db,user,question,today) {
  const {cycleStartDay}=await readPreferences(db,user);
  const current=financeCycle(undefined,cycleStartDay,today);
  const month=selectMonth(question,current.month);
  if (!validMonth(month,current.month)) return {answer:'Hãy chọn một kỳ tài chính đã bắt đầu, ví dụ “Thu chi tháng 11/2026”.'};
  const {from,through:to}=financeCycle(month,cycleStartDay,today);
  const [totals]=await db.execute(`SELECT COUNT(*) AS count,
    CAST(COALESCE(SUM(CASE WHEN kind='income' THEN amount ELSE 0 END),0) AS CHAR) AS income,
    CAST(COALESCE(SUM(CASE WHEN kind='expense' THEN amount ELSE 0 END),0) AS CHAR) AS expense
    FROM finance_transactions
    WHERE user_id=? AND deleted_at IS NULL AND transaction_date BETWEEN ? AND ?`,[user,from,to]);
  const net=BigInt(totals.income)-BigInt(totals.expense);
  const answer=!Number(totals.count) ? 'Chưa có giao dịch thu hoặc chi trong kỳ này.'
    : net>0n ? 'Bạn có dư trong kỳ này.' : net<0n ? 'Bạn chi nhiều hơn thu trong kỳ này.' : 'Thu và chi cân bằng trong kỳ này.';
  return {answer,card:{type:'cashflow',from,to,income:totals.income,expense:totals.expense,net:net.toString()},
    action:action('reports','Xem báo cáo',month)};
}

async function budgets(db,user,question,today) {
  const current=today.slice(0,7);
  const month=selectMonth(question,current);
  if (!validMonth(month,current) || month<'1900-01') return {answer:'Hãy chọn một tháng đã bắt đầu để xem ngân sách.'};
  const {items}=await getBudgetPeriod(db,user,month,financePeriodEnd(month,today));
  const flagged=['over','exhausted','warning'].flatMap(status=>items.filter(item=>item.status===status));
  const answer=!items.length ? 'Bạn chưa đặt ngân sách trong tháng này.'
    : flagged.length ? `Có ${flagged.length} danh mục chạm ngưỡng cảnh báo hoặc đã dùng hết hạn mức.`
    : 'Chưa có danh mục nào chạm ngưỡng cảnh báo trong tháng này.';
  return {answer,card:{type:'budgets',month,items:flagged.slice(0,4).map(({category,status,remaining,percent})=>({category,status,remaining,percent}))},
    action:action('budgets','Xem ngân sách',month)};
}

async function goals(db,user,question) {
  const items=await listGoals(db,user);
  const named=items.filter(item=>question.includes(normalize(item.name)));
  const selected=named.length ? named : items;
  return {answer:selected.length ? 'Đây là tiến độ các hũ tiết kiệm của bạn.' : 'Bạn chưa có hũ tiết kiệm.',
    card:{type:'goals',items:selected.slice(0,4).map(({name,savedAmount,targetAmount})=>({name,savedAmount,targetAmount}))},
    action:action('goals','Xem mục tiêu')};
}

async function recentTransactions(db,user,today) {
  const items=await db.execute(`SELECT t.kind,CAST(t.amount AS CHAR) AS amount,
    DATE_FORMAT(t.transaction_date,'%Y-%m-%d') AS date,t.note,COALESCE(c.name,'Chưa phân loại') AS category
    FROM finance_transactions t LEFT JOIN finance_categories c
      ON c.user_id=t.user_id AND c.id=t.category_id AND c.kind=t.kind
    WHERE t.user_id=? AND t.deleted_at IS NULL AND t.transaction_date<=?
    ORDER BY t.transaction_date DESC,t.id DESC LIMIT 4`,[user,today]);
  return {answer:items.length ? 'Đây là các khoản thu chi gần đây nhất.' : 'Bạn chưa có khoản thu chi nào.',
    card:{type:'recent',items},action:action('transactions','Xem giao dịch')};
}

async function walletBalances(db,user) {
  const {active,totals}=await db.transaction(async tx=>{
    const active=(await listWallets(tx,user)).filter(wallet=>!wallet.archivedAt);
    return {active,...await walletPosition(tx,user,active)};
  });
  return {answer:active.length>4 ? `Bạn có ${active.length} ví đang hoạt động. Đây là 4 ví đầu tiên.`
    : active.length ? 'Đây là số dư các ví đang hoạt động.' : 'Bạn chưa có ví đang hoạt động.',
    card:{type:'wallets',net:totals.net,...(totals.debt!=='0' ? {debt:totals.debt} : {}),
      items:active.slice(0,4).map(({name,kind,balance})=>({name,kind,balance}))},
    action:action('wallets','Mở Ví của tôi')};
}

export async function answerFinanceAssistant({db,user,message,today=localFinanceDate()}) {
  const question=normalize(message);
  const howTo=/\b(?:cach|huong dan|lam sao|o dau|the nao de)\b/.test(question);
  if (!howTo) {
    if (/\b(?:giao dich|khoan thu|khoan chi) (?:gan day|moi nhat)\b/.test(question)) return recentTransactions(db,user,today);
    if (/\b(?:so du (?:cac |tat ca (?:cac )?)?vi|so du hien tai|tong so du|xem vi cua toi)\b/.test(question)) return walletBalances(db,user);
    if (/\b(?:ngan sach|han muc)\b/.test(question) && /\b(?:sap|vuot|het|con|canh bao|thang|tinh hinh|tien do)\b/.test(question)) return budgets(db,user,question,today);
    if (/\b(?:tien do tiet kiem|muc tieu.*(?:con thieu|da danh|duoc bao nhieu)|(?:hu|tiet kiem).*(?:con thieu|da danh|duoc bao nhieu)|tien do.*(?:muc tieu|hu))\b/.test(question)) return goals(db,user,question);
    if (/\b(?:thu chi|thu tru chi|tong thu|tong chi|chi bao nhieu|thu bao nhieu|chi tieu|co du|du bao nhieu|thu nhap bao nhieu)\b/.test(question)) return cashflow(db,user,question,today);
  }
  const guide=guides.find(([pattern])=>pattern.test(question));
  return guide ? {answer:guide[1],action:action(guide[2],guide[3])} : clarification;
}
