import { Router } from 'express';
import { ApiError, reply } from '../middleware/errors.js';
import { csrfGuard } from '../middleware/security.js';
import { lockBudgetOwner } from '../services/budgets.js';
import { summarizeObligationBalances } from '../services/obligation-balances.js';
import { validRequestId } from '../services/payment-methods.js';
import { checkWalletBalances, getWallet, lockWalletRows } from '../services/wallets.js';
import { writeTransaction } from './transactions.js';
import { isFinanceDate, isFinanceId, isVnd, localFinanceDate } from '../../shared/transaction-policy.mjs';
import { canArchiveObligation, isLoan, isObligationDueDate, obligationDueDate, obligationLabels, obligationSummary, recurringSchedule } from '../../shared/obligation-policy.mjs';

const invalid=message=>new ApiError(400,'OBLIGATION_INVALID',message);
const conflict=message=>new ApiError(409,'OBLIGATION_CONFLICT',message);
const columns=`o.id,o.kind,o.title,o.counterparty,o.amount,o.installments,o.note,o.stopped_at AS stoppedAt,o.archived_at AS archivedAt,
  o.recurring_periods AS recurringPeriods,DATE_FORMAT(o.last_due,'%Y-%m-%d') AS lastDue,
  o.opening_wallet_id AS openingWalletId,DATE_FORMAT(o.first_due,'%Y-%m-%d') AS firstDue`;
const aggregate=`LEFT JOIN (
  SELECT obligation_id,COUNT(*) AS paymentCount,SUM(amount) AS paidAmount
  FROM finance_obligation_payments WHERE user_id=? GROUP BY obligation_id
) p ON p.obligation_id=o.id`;

const clean=(value,max)=>typeof value==='string' && value.length<=max && !value.includes('\0') ? value.trim() : null;
const positive=value=>isVnd(value) && value!=='0';

function feeLimit({recurringPeriods:periods=null,lastDue:date=null},firstDue,paid=0) {
  const lastDue=date==='' ? null : date;
  if (periods!==null && (!Number.isSafeInteger(periods) || periods<1)) throw invalid('Nhập số kỳ còn phải trả từ 1 trở lên.');
  const recurringPeriods=periods===null ? null : periods+paid;
  const schedule=recurringSchedule(firstDue,recurringPeriods,lastDue);
  if (!schedule || (schedule.totalPeriods!==null && schedule.totalPeriods<=paid)) {
    throw invalid('Chọn số kỳ hoặc ngày kỳ cuối hợp lệ cho các kỳ chưa thanh toán.');
  }
  return {recurringPeriods,lastDue};
}

async function items(db,user,today,id) {
  const rows=await db.execute(`SELECT ${columns},COALESCE(p.paymentCount,0) AS paymentCount,
    CAST(COALESCE(p.paidAmount,0) AS CHAR) AS paidAmount
    FROM finance_obligations o ${aggregate} WHERE o.user_id=? AND o.deleted_at IS NULL${id ? ' AND o.id=?' : ''} ORDER BY o.id DESC`,[user,user,...(id ? [id] : [])]);
  return rows.map(row=>obligationSummary({...row,paymentCount:Number(row.paymentCount)},today));
}

async function owned(db,user,id,today) {
  const [item]=isFinanceId(id) ? await items(db,user,today,id) : [];
  if (!item) throw new ApiError(404,'OBLIGATION_NOT_FOUND','Không tìm thấy khoản đến hạn.');
  return item;
}

async function walletForPayment(tx,user,walletId,delta) {
  await lockWalletRows(tx,user,[walletId]);
  const wallet=await getWallet(tx,user,walletId);
  if (wallet.archivedAt || !['cash','bank'].includes(wallet.kind)) throw invalid('Chọn ví tiền mặt hoặc Ví tài khoản đang hoạt động.');
  if (delta<0n && BigInt(wallet.availableBalance)<-delta) throw conflict('Ví không đủ tiền khả dụng để ghi nhận khoản này.');
}

async function recordPrincipal(tx,{user,walletId,requestId,delta,date,note}) {
  await tx.execute(`INSERT INTO finance_wallet_movements(user_id,wallet_id,operation_key,kind,delta,movement_date,note)
    VALUES (?,?,?,'obligation',?,?,?)`,[user,walletId,requestId,delta.toString(),date,note]);
  await checkWalletBalances(tx,user,[walletId]);
}

export function createObligationsRouter({db,config}) {
  const router=Router();
  router.use((request,response,next)=>{
    response.set('Cache-Control','no-store');
    return request.method==='GET' ? next() : csrfGuard(config)(request,response,next);
  });
  router.get('/',async(request,response)=>{
    const today=localFinanceDate();
    const records=await items(db,request.authUser.id,today);
    reply(response,200,'OBLIGATIONS_LIST','Danh sách khoản đến hạn.',{today,items:records,balances:summarizeObligationBalances(records)});
  });
  router.get('/reminders',async(request,response)=>{
    const records=(await items(db,request.authUser.id,localFinanceDate())).filter(item=>!item.archivedAt);
    const overdue=records.filter(item=>item.status==='overdue').length;
    const soon=records.filter(item=>item.status==='soon').length;
    reply(response,200,'OBLIGATION_REMINDERS','Nhắc khoản đến hạn.',{overdue,soon});
  });
  router.get('/:id',async(request,response)=>{
    const user=request.authUser.id;
    const result=await db.transaction(async tx=>{
      const item=await owned(tx,user,request.params.id,localFinanceDate());
      const payments=await tx.execute(`SELECT p.id,p.amount,p.period_index AS periodIndex,p.transaction_id AS transactionId,
        DATE_FORMAT(p.paid_on,'%Y-%m-%d') AS date,w.name AS wallet
        FROM finance_obligation_payments p JOIN finance_wallets w ON w.user_id=p.user_id AND w.id=p.wallet_id
        WHERE p.user_id=? AND p.obligation_id=? ORDER BY p.period_index DESC`,[user,item.id]);
      return {item,payments};
    });
    reply(response,200,'OBLIGATION_DETAIL','Chi tiết khoản đến hạn.',result);
  });
  router.post('/',async(request,response)=>{
    const user=request.authUser.id,today=localFinanceDate();
    const {kind,amount,firstDue:dueInput,requestId,openingWalletId=null}=request.body || {};
    const firstDue=dueInput==='' ? null : dueInput ?? null;
    const title=clean(request.body?.title,100);
    const counterparty=clean(request.body?.counterparty ?? '',100);
    const note=clean(request.body?.note ?? '',500);
    const installments=kind==='installment' ? request.body.installments : 1;
    if (!Object.hasOwn(obligationLabels,kind) || !title || counterparty===null || note===null || !positive(amount) ||
        !isObligationDueDate(kind,firstDue) || !validRequestId(requestId)) throw invalid('Kiểm tra tên, số tiền và ngày đến hạn.');
    if (isLoan(kind) && !counterparty) throw invalid('Nhập tên người bạn vay hoặc cho mượn.');
    if (!Number.isInteger(installments) || installments<1 || installments>120 || (firstDue && !obligationDueDate(firstDue,installments-1))) {
      throw invalid('Nhập số kỳ hợp lệ từ 1 đến 120.');
    }
    if (openingWalletId!==null && (!isLoan(kind) || !isFinanceId(openingWalletId))) throw invalid('Chọn ví ghi nhận tiền gốc hợp lệ.');
    const {recurringPeriods,lastDue}=kind==='recurring' ? feeLimit(request.body,firstDue) : {recurringPeriods:null,lastDue:null};

    const result=await db.transaction(async tx=>{
      await lockBudgetOwner(tx,user);
      const [existing]=await tx.execute(`SELECT ${columns},o.deleted_at AS deletedAt FROM finance_obligations o WHERE user_id=? AND request_key=?`,[user,requestId]);
      if (existing) {
        if (existing.deletedAt) throw conflict('Khoản đã được xóa. Hãy tạo khoản mới.');
        const fields={kind,title,counterparty,amount,firstDue,installments,openingWalletId,note,recurringPeriods,lastDue};
        if (Object.keys(fields).some(key=>existing[key]!==fields[key])) throw conflict('Mã yêu cầu đã được dùng cho khoản khác.');
        return {item:await owned(tx,user,existing.id,today),replayed:true};
      }
      if (openingWalletId) {
        const delta=BigInt(amount)*(kind==='borrow' ? 1n : -1n);
        await walletForPayment(tx,user,openingWalletId,delta);
        await recordPrincipal(tx,{user,walletId:openingWalletId,requestId,delta,date:today,
          note:`${kind==='borrow' ? 'Nhận tiền vay' : 'Cho mượn tiền'} · ${title} · ${counterparty}`});
      }
      await tx.execute(`INSERT INTO finance_obligations(user_id,kind,title,counterparty,amount,first_due,recorded_on,installments,opening_wallet_id,note,request_key,recurring_periods,last_due)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,[user,kind,title,counterparty,amount,firstDue,today,installments,openingWalletId,note,requestId,recurringPeriods,lastDue]);
      const [{id}]=await tx.execute('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
      return {item:await owned(tx,user,id,today),replayed:false};
    });
    reply(response,result.replayed ? 200 : 201,'OBLIGATION_SAVED','Đã lưu khoản đến hạn.',result);
  });
  router.put('/:id/end',async(request,response)=>{
    const user=request.authUser.id,id=request.params.id,today=localFinanceDate();
    const body=request.body || {};
    const item=await db.transaction(async tx=>{
      await lockBudgetOwner(tx,user);
      const current=await owned(tx,user,id,today);
      if (current.kind!=='recurring' || !current.canPay) throw invalid('Chọn khoản phí định kỳ đang theo dõi.');
      if (body.paymentCount!==current.paymentCount) throw conflict('Khoản phí vừa thay đổi. Hãy mở lại để đặt kỳ cuối.');
      const {recurringPeriods,lastDue}=feeLimit(body,current.firstDue,current.paymentCount);
      await tx.execute('UPDATE finance_obligations SET recurring_periods=?,last_due=? WHERE user_id=? AND id=?',
        [recurringPeriods,lastDue,user,id]);
      return owned(tx,user,id,today);
    });
    reply(response,200,'OBLIGATION_END_SAVED','Đã cập nhật kỳ cuối.',item);
  });
  router.put('/:id/archive',async(request,response)=>{
    const user=request.authUser.id,id=request.params.id;
    const archived=request.body?.archived;
    if (typeof archived!=='boolean') throw invalid('Chọn lưu trữ hoặc khôi phục khoản.');
    const item=await db.transaction(async tx=>{
      await lockBudgetOwner(tx,user);
      const today=localFinanceDate();
      const current=await owned(tx,user,id,today);
      if (Boolean(current.archivedAt)===archived) return current;
      if (archived && !canArchiveObligation(current)) throw conflict('Chỉ lưu trữ khoản đã thanh toán hoặc phí đã dừng nhắc.');
      await tx.execute(`UPDATE finance_obligations SET archived_at=${archived ? 'UTC_TIMESTAMP(6)' : 'NULL'} WHERE user_id=? AND id=?`,[user,id]);
      return owned(tx,user,id,today);
    });
    reply(response,200,'OBLIGATION_ARCHIVE_SAVED',archived ? 'Đã lưu trữ khoản.' : 'Đã khôi phục khoản.',item);
  });
  router.delete('/:id',async(request,response)=>{
    const user=request.authUser.id,id=request.params.id;
    await db.transaction(async tx=>{
      await lockBudgetOwner(tx,user);
      if (isFinanceId(id)) {
        const [deleted]=await tx.execute('SELECT 1 FROM finance_obligations WHERE user_id=? AND id=? AND deleted_at IS NOT NULL',[user,id]);
        if (deleted) return;
      }
      const item=await owned(tx,user,id,localFinanceDate());
      if (!item.canDelete) throw conflict('Khoản đã ghi nhận tiền vào sổ. Bạn có thể lưu trữ sau khi xử lý xong.');
      await tx.execute('UPDATE finance_obligations SET deleted_at=UTC_TIMESTAMP(6) WHERE user_id=? AND id=?',[user,id]);
    });
    reply(response,200,'OBLIGATION_DELETED','Đã xóa khoản.',{id});
  });
  router.post('/:id/payments',async(request,response)=>{
    const user=request.authUser.id,id=request.params.id;
    const today=localFinanceDate();
    const {walletId,amount,date,categoryId,periodIndex,requestId}=request.body || {};
    if (!positive(amount) || !isFinanceId(walletId) || !isFinanceDate(date) || date>today ||
        !Number.isInteger(periodIndex) || periodIndex<0 || !validRequestId(requestId)) throw invalid('Kiểm tra số tiền, ví và ngày thanh toán thực tế.');
    const result=await db.transaction(async tx=>{
      await lockBudgetOwner(tx,user);
      const item=await owned(tx,user,id,today);
      const [existing]=await tx.execute(`SELECT p.obligation_id AS obligationId,p.wallet_id AS walletId,p.period_index AS periodIndex,p.amount,
        DATE_FORMAT(paid_on,'%Y-%m-%d') AS date,t.category_id AS categoryId
        FROM finance_obligation_payments p LEFT JOIN finance_transactions t ON t.user_id=p.user_id AND t.id=p.transaction_id
        WHERE p.user_id=? AND p.request_key=?`,[user,requestId]);
      if (existing) {
        if (existing.obligationId!==id || existing.walletId!==walletId || existing.amount!==amount || existing.date!==date ||
            existing.periodIndex!==periodIndex || existing.categoryId!==(categoryId || null)) throw conflict('Mã yêu cầu đã được dùng cho lần thanh toán khác.');
        return {item,replayed:true};
      }
      if (!item.canPay || periodIndex!==item.paymentCount) throw conflict('Kỳ này đã thay đổi. Hãy tải lại danh sách trước khi ghi nhận.');
      if (isLoan(item.kind) && BigInt(amount)>BigInt(item.remaining)) throw invalid('Số tiền vượt phần gốc còn lại.');
      if (item.kind==='installment' && amount!==item.amount) throw invalid('Nhập đúng số tiền của kỳ trả góp.');
      const delta=BigInt(amount)*(item.kind==='lend' ? 1n : -1n);
      await walletForPayment(tx,user,walletId,delta);
      let transactionId=null;
      if (isLoan(item.kind)) {
        if (categoryId) throw invalid('Khoản trả gốc được ghi riêng trong lịch sử ví.');
        await recordPrincipal(tx,{user,walletId,requestId,delta,date,
          note:`${item.kind==='lend' ? 'Thu lại tiền gốc' : 'Trả tiền gốc'} · ${item.title} · ${item.counterparty}`});
      } else {
        if (!isFinanceId(categoryId)) throw invalid('Chọn danh mục chi.');
        const transaction=await writeTransaction(tx,user,{kind:'expense',amount,walletId,categoryId,date,note:item.title,requestId});
        transactionId=transaction.id;
      }
      await tx.execute(`INSERT INTO finance_obligation_payments(user_id,obligation_id,wallet_id,transaction_id,period_index,paid_on,amount,request_key)
        VALUES (?,?,?,?,?,?,?,?)`,[user,id,walletId,transactionId,periodIndex,date,amount,requestId]);
      return {item:await owned(tx,user,id,today),replayed:false};
    });
    reply(response,result.replayed ? 200 : 201,'OBLIGATION_PAYMENT_SAVED','Đã ghi nhận thanh toán.',result);
  });
  const setReminder=paused=>async(request,response)=>{
    const user=request.authUser.id,id=request.params.id;
    const item=await db.transaction(async tx=>{
      await lockBudgetOwner(tx,user);
      const today=localFinanceDate();
      const current=await owned(tx,user,id,today);
      if (current.archivedAt || current.kind!=='recurring' || current.status==='paid') throw invalid('Chọn một khoản phí định kỳ đang theo dõi và còn kỳ phải trả.');
      if (Boolean(current.stoppedAt)===paused) return current;
      await tx.execute(`UPDATE finance_obligations SET stopped_at=${paused ? 'UTC_TIMESTAMP(6)' : 'NULL'} WHERE user_id=? AND id=?`,[user,id]);
      return owned(tx,user,id,today);
    });
    reply(response,200,paused ? 'OBLIGATION_STOPPED' : 'OBLIGATION_RESUMED',
      paused ? 'Đã dừng nhắc khoản phí.' : 'Đã tiếp tục nhắc khoản phí.',item);
  };
  router.post('/:id/stop',setReminder(true));
  router.post('/:id/resume',setReminder(false));
  return router;
}
