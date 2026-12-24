import { createHash } from 'node:crypto';
import { ApiError } from '../middleware/errors.js';
import { checkWalletBalances, listWallets } from './wallets.js';
import { isFinanceDate, isVnd, localFinanceDate } from '../../shared/transaction-policy.mjs';
import { methodByKind, validRequestId } from './payment-methods.js';
import { canArchiveObligation, isLoan, isObligationDueDate, obligationDueDate, obligationLabels, obligationSummary, recurringSchedule } from '../../shared/obligation-policy.mjs';

export const backupTables={
  categories:['finance_categories','id,kind,name,icon,color,hidden_at,default_key'],
  wallets:['finance_wallets','id,name,kind,opening_amount,credit_limit,payment_due,note,archived_at,bank_name,currency,created_at'],
  transactions:['finance_transactions','id,kind,amount,wallet_id,category_id,transaction_date,note,revision,deleted_at,payment_method,request_key'],
  transactionHistory:['finance_transaction_history','id,transaction_id,action,before_state,after_state,changed_at'],
  walletMovements:['finance_wallet_movements','id,wallet_id,related_wallet_id,operation_key AS movement_group,kind,delta,movement_date,note,created_at'],
  budgets:['finance_budgets','id,category_id,period,base_amount,carry_amount,threshold,auto_renew'],
  goals:['finance_goals','id,name,target_amount,saved_amount,due_date,note,deleted_at'],
  goalContributions:['finance_goal_contributions','id,goal_id,wallet_id,direction,amount,request_key,entry_date,created_at'],
  obligations:['finance_obligations','id,kind,title,counterparty,amount,first_due,recorded_on,installments,opening_wallet_id,note,request_key,stopped_at,recurring_periods,last_due,archived_at'],
  obligationPayments:['finance_obligation_payments','id,obligation_id,wallet_id,transaction_id,period_index,paid_on,amount,request_key'],
  profile:['user_profiles','full_name,birth_date,hometown,monthly_income,usage_purpose,usage_purpose_note'],
};
const invalid=message=>new ApiError(400,'BACKUP_INVALID',message||'Bản sao lưu không hợp lệ hoặc có dữ liệu tài chính không nhất quán.');
const id=value=>typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value);
const date=value=>typeof value==='string'&&isFinanceDate(value.slice(0,10));
const text=(value,max)=>typeof value==='string'&&value.length<=max&&!value.includes('\0');
const timestamp=value=>value==null||typeof value==='string'&&/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6}|Z)?$/.test(value);
const signed=value=>typeof value==='string'&&/^(?:0|-?[1-9]\d{0,29})$/.test(value);
const positiveAmount=value=>isVnd(value)&&value!=='0';

// Import only financial records into an empty financial workspace. Authentication,
// verification and the receiving user's profile never come from uploaded JSON.
export async function restoreFinance(tx,user,{backup,requestId,confirm}={}){
  if(confirm!==true||!validRequestId(requestId)||backup?.version!==2||!backup.data||typeof backup.data!=='object')throw invalid('Chọn bản sao lưu LÁ phiên bản 2 và xác nhận khôi phục.');
  const hash=createHash('sha256').update(JSON.stringify(backup.data)).digest('hex');
  const data={obligations:[],obligationPayments:[],...backup.data};
  const [receipt]=await tx.execute('SELECT request_key,payload_hash FROM finance_imports WHERE user_id=? AND (request_key=? OR payload_hash=?)',[user,requestId,hash]);
  if(receipt){if(receipt.payload_hash!==hash)throw new ApiError(409,'BACKUP_REQUEST_CONFLICT','Mã yêu cầu đã dùng cho bản sao lưu khác.');return {replayed:true};}
  for(const section of Object.keys(backupTables).filter(key=>key!=='profile')){
    if(!Array.isArray(data[section])||data[section].length>2000)throw invalid('Mỗi phần sao lưu cần là danh sách tối đa 2.000 bản ghi.');
    if(new Set(data[section].map(row=>row?.id)).size!==data[section].length||data[section].some(row=>!row||!id(row.id)))throw invalid();
  }
  for(const table of ['finance_wallets','finance_transactions','finance_goals','finance_budgets','finance_wallet_movements','finance_obligations']){
    const alive=table==='finance_obligations' ? ' AND deleted_at IS NULL' : '';
    const [row]=await tx.execute(`SELECT COUNT(*) AS total FROM ${table} WHERE user_id=?${alive}`,[user]);
    if(Number(row.total))throw new ApiError(409,'BACKUP_ACCOUNT_NOT_EMPTY','Chỉ khôi phục vào tài khoản chưa có ví, giao dịch, ngân sách hoặc mục tiêu để tránh ghi đè và cộng trùng tài sản.');
  }
  const maps={categories:new Map(),wallets:new Map(),transactions:new Map(),goals:new Map(),obligations:new Map()};
  const mapped=(section,value)=>{const found=maps[section].get(value);if(!found)throw invalid('Bản sao lưu tham chiếu dữ liệu không tồn tại.');return found;};
  async function insert(table,values){
    await tx.execute(`INSERT INTO ${table}(user_id,${Object.keys(values).join(',')}) VALUES (?,${Object.keys(values).map(()=>'?').join(',')})`,[user,...Object.values(values)]);
    const [row]=await tx.execute('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');return row.id;
  }
  for(const row of data.categories){
    if(!['income','expense'].includes(row.kind)||!text(row.name,80)||!row.name.trim()||(row.icon!=null&&!/^[a-z0-9-]{1,24}$/.test(row.icon))||(row.color!=null&&!/^#[a-f0-9]{6}$/i.test(row.color))||!timestamp(row.hidden_at)||(row.default_key!=null&&!/^[a-z0-9_-]{1,24}$/.test(row.default_key)))throw invalid();
    const [existing]=await tx.execute('SELECT id FROM finance_categories WHERE user_id=? AND kind=? AND name=?',[user,row.kind,row.name]);
    const values={kind:row.kind,name:row.name,icon:row.icon,color:row.color,hidden_at:row.hidden_at,default_key:row.default_key};
    // Seeded defaults may already exist after onboarding. Retain those identifiers.
    if(existing){
      await tx.execute('UPDATE finance_categories SET icon=?,color=?,hidden_at=? WHERE user_id=? AND id=?',[row.icon,row.color,row.hidden_at,user,existing.id]);
      maps.categories.set(row.id,existing.id);
    }else{
      if(row.default_key){const [used]=await tx.execute('SELECT id FROM finance_categories WHERE user_id=? AND default_key=?',[user,row.default_key]);if(used)values.default_key=null;}
      maps.categories.set(row.id,await insert('finance_categories',values));
    }
  }
  for(const row of data.wallets){
    if(!text(row.name,80)||!row.name.trim()||!Object.hasOwn(methodByKind,row.kind)||!signed(row.opening_amount)||row.opening_amount.replace('-','').length>18||row.currency!=='VND'||!text(row.note,500)||(row.bank_name!=null&&!text(row.bank_name,100))||!timestamp(row.created_at)||!timestamp(row.archived_at)||(row.payment_due!=null&&!date(row.payment_due)))throw invalid();
    if(row.kind==='credit'&&(!isVnd(row.credit_limit)||row.credit_limit==='0'||!isVnd(row.opening_amount)))throw invalid();
    maps.wallets.set(row.id,await insert('finance_wallets',Object.fromEntries(['name','kind','opening_amount','credit_limit','payment_due','note','archived_at','bank_name','currency','created_at'].map(key=>[key,row[key]]))));
  }
  for(const row of data.goals){
    if(!text(row.name,100)||!row.name.trim()||!isVnd(row.target_amount)||row.target_amount==='0'||!isVnd(row.saved_amount)||(row.due_date!=null&&!date(row.due_date))||(row.note!=null&&!text(row.note,500))||!timestamp(row.deleted_at))throw invalid();
    maps.goals.set(row.id,await insert('finance_goals',Object.fromEntries(['name','target_amount','saved_amount','due_date','note','deleted_at'].map(key=>[key,row[key]]))));
  }
  for(const row of data.transactions){
    const wallet=data.wallets.find(wallet=>wallet.id===row.wallet_id),category=data.categories.find(category=>category.id===row.category_id);
    if(!wallet||!category||category.kind!==row.kind||!isVnd(row.amount)||row.amount==='0'||!date(row.transaction_date)||!text(row.note,500)||!Number.isInteger(row.revision)||row.revision<1||!timestamp(row.deleted_at)||(row.payment_method!=null&&row.payment_method!==methodByKind[wallet.kind])||(row.request_key!=null&&!validRequestId(row.request_key)))throw invalid();
    maps.transactions.set(row.id,await insert('finance_transactions',{kind:row.kind,amount:row.amount,wallet_id:mapped('wallets',row.wallet_id),category_id:mapped('categories',row.category_id),transaction_date:row.transaction_date.slice(0,10),note:row.note,revision:row.revision,deleted_at:row.deleted_at,payment_method:row.payment_method,request_key:row.request_key}));
  }
  for(const row of data.walletMovements){
    if(!validRequestId(row.movement_group)||!['transfer','payment','adjustment','obligation'].includes(row.kind)||!signed(row.delta)||row.delta==='0'||!date(row.movement_date)||!timestamp(row.created_at)||!text(row.note,500))throw invalid();
    const group=data.walletMovements.filter(item=>item.movement_group===row.movement_group);
    const single=row.kind==='adjustment'||row.kind==='obligation';
    if(single?group.length!==1||row.related_wallet_id!=null:group.length!==2||!group.some(item=>item.id!==row.id&&item.kind===row.kind&&item.wallet_id===row.related_wallet_id&&item.related_wallet_id===row.wallet_id&&item.movement_date===row.movement_date&&item.note===row.note&&(row.kind==='transfer'?BigInt(item.delta)===-BigInt(row.delta):item.delta===row.delta)))throw invalid();
    if(!single){
      const source=data.wallets.find(item=>item.id===row.wallet_id),other=data.wallets.find(item=>item.id===row.related_wallet_id);
      if(!source||!other||source.id===other.id||(row.kind==='transfer'&&(source.kind==='credit'||other.kind==='credit'))||(row.kind==='payment'&&((source.kind==='credit')===(other.kind==='credit')||BigInt(row.delta)>=0n)))throw invalid();
    }
    await insert('finance_wallet_movements',{wallet_id:mapped('wallets',row.wallet_id),related_wallet_id:row.related_wallet_id==null?null:mapped('wallets',row.related_wallet_id),operation_key:row.movement_group,kind:row.kind,delta:row.delta,movement_date:row.movement_date.slice(0,10),note:row.note,created_at:row.created_at});
  }
  const allocation=new Map(),linked=new Map();
  for(const row of data.goalContributions){
    if(!['deposit','withdraw'].includes(row.direction)||!isVnd(row.amount)||row.amount==='0'||!validRequestId(row.request_key)||!date(row.entry_date)||!timestamp(row.created_at)||data.wallets.find(wallet=>wallet.id===row.wallet_id)?.kind==='credit')throw invalid();
    const key=row.goal_id+':'+row.wallet_id,delta=(row.direction==='deposit'?1n:-1n)*BigInt(row.amount);
    allocation.set(key,(allocation.get(key)||0n)+delta);linked.set(row.goal_id,(linked.get(row.goal_id)||0n)+delta);
    await insert('finance_goal_contributions',{goal_id:mapped('goals',row.goal_id),wallet_id:mapped('wallets',row.wallet_id),direction:row.direction,amount:row.amount,request_key:row.request_key,entry_date:row.entry_date.slice(0,10),created_at:row.created_at});
  }
  if([...allocation.values()].some(value=>value<0n)||data.goals.some(row=>(linked.get(row.id)||0n)>BigInt(row.saved_amount)))throw invalid();
  for(const row of data.budgets){
    if(!date(row.period)||row.period.slice(8,10)!=='01'||!isVnd(row.base_amount)||row.base_amount==='0'||!/^\d{1,24}$/.test(row.carry_amount)||!Number.isInteger(row.threshold)||row.threshold<1||row.threshold>100||![0,1].includes(row.auto_renew)||data.categories.find(category=>category.id===row.category_id)?.kind!=='expense')throw invalid();
    await insert('finance_budgets',{category_id:mapped('categories',row.category_id),period:row.period.slice(0,10),base_amount:row.base_amount,carry_amount:row.carry_amount,threshold:row.threshold,auto_renew:row.auto_renew});
  }
  const remapState=value=>{
    if(value==null)return null;const state=typeof value==='string'?JSON.parse(value):value;
    if(!state||typeof state!=='object')throw invalid();
    return JSON.stringify({...state,id:mapped('transactions',state.id),walletId:mapped('wallets',state.walletId),categoryId:mapped('categories',state.categoryId)});
  };
  for(const row of data.transactionHistory){
    if(!['create','update','delete'].includes(row.action)||!timestamp(row.changed_at))throw invalid();
    await insert('finance_transaction_history',{transaction_id:mapped('transactions',row.transaction_id),action:row.action,before_state:remapState(row.before_state),after_state:remapState(row.after_state),changed_at:row.changed_at});
  }
  const usedMovements=new Set(),paymentTotals=new Map(),recurringSchedules=new Map();
  const principal=(requestId,walletId,delta,paidOn)=>{
    const movement=data.walletMovements.find(row=>row.kind==='obligation'&&row.movement_group===requestId);
    if (!movement || usedMovements.has(requestId) || movement.wallet_id!==walletId || movement.delta!==delta.toString() ||
        (paidOn && movement.movement_date.slice(0,10)!==paidOn)) throw invalid();
    usedMovements.add(requestId);
  };
  for(const row of data.obligations){
    const firstDue=typeof row.first_due==='string' ? row.first_due.slice(0,10) : row.first_due;
    const recordedOn=row.recorded_on ?? null;
    const recurringPeriods=row.recurring_periods ?? null;
    const lastDue=typeof row.last_due==='string' ? row.last_due.slice(0,10) : row.last_due ?? null;
    if(!Object.hasOwn(obligationLabels,row.kind)||!text(row.title,100)||!row.title.trim()||!text(row.counterparty,100)||
       (isLoan(row.kind)&&!row.counterparty.trim())||!isVnd(row.amount)||row.amount==='0'||!isObligationDueDate(row.kind,firstDue)||
       !Number.isInteger(row.installments)||row.installments<1||row.installments>120||(firstDue&&!obligationDueDate(firstDue,row.installments-1))||
       (row.kind!=='installment'&&row.installments!==1)||!validRequestId(row.request_key)||!timestamp(row.stopped_at)||
       (row.stopped_at&&row.kind!=='recurring')||!timestamp(row.archived_at)||(recordedOn!==null&&!date(recordedOn))||!text(row.note,500))throw invalid();
    if (row.kind==='recurring') {
      const schedule=recurringSchedule(firstDue,recurringPeriods,lastDue);
      if (!schedule) throw invalid();
      recurringSchedules.set(row.id,schedule);
    } else if (recurringPeriods!==null || lastDue!==null) throw invalid();
    if(row.opening_wallet_id!=null){
      if(!isLoan(row.kind)||!['cash','bank'].includes(data.wallets.find(wallet=>wallet.id===row.opening_wallet_id)?.kind))throw invalid();
      principal(row.request_key,row.opening_wallet_id,BigInt(row.amount)*(row.kind==='borrow'?1n:-1n));
    }
    await tx.execute('DELETE FROM finance_obligations WHERE user_id=? AND request_key=? AND deleted_at IS NOT NULL',[user,row.request_key]);
    maps.obligations.set(row.id,await insert('finance_obligations',{
      kind:row.kind,title:row.title,counterparty:row.counterparty,amount:row.amount,first_due:firstDue,recorded_on:recordedOn?.slice(0,10) ?? null,
      installments:row.installments,opening_wallet_id:row.opening_wallet_id==null?null:mapped('wallets',row.opening_wallet_id),
      note:row.note,request_key:row.request_key,stopped_at:row.stopped_at,recurring_periods:recurringPeriods,last_due:lastDue,archived_at:row.archived_at ?? null,
    }));
  }
  for(const row of [...data.obligationPayments].sort((a,b)=>a.period_index-b.period_index)){
    const commitment=data.obligations.find(item=>item.id===row.obligation_id);
    const previous=paymentTotals.get(row.obligation_id) ?? {count:0,amount:0n};
    if(!commitment||row.period_index!==previous.count||!positiveAmount(row.amount)||!date(row.paid_on)||!validRequestId(row.request_key)||
       !['cash','bank'].includes(data.wallets.find(wallet=>wallet.id===row.wallet_id)?.kind))throw invalid();
    const paidOn=row.paid_on.slice(0,10);
    const amount=previous.amount+BigInt(row.amount);
    if(isLoan(commitment.kind)){
      if(row.transaction_id!=null||amount>BigInt(commitment.amount))throw invalid();
      principal(row.request_key,row.wallet_id,BigInt(row.amount)*(commitment.kind==='lend'?1n:-1n),paidOn);
    }else{
      if(commitment.kind==='installment'&&(row.period_index>=commitment.installments||row.amount!==commitment.amount))throw invalid();
      const totalPeriods=recurringSchedules.get(commitment.id)?.totalPeriods;
      if (totalPeriods!=null && row.period_index>=totalPeriods) throw invalid();
      const linkedTransaction=data.transactions.find(item=>item.id===row.transaction_id);
      if(!linkedTransaction||linkedTransaction.kind!=='expense'||linkedTransaction.wallet_id!==row.wallet_id||linkedTransaction.deleted_at||
         linkedTransaction.amount!==row.amount||linkedTransaction.request_key!==row.request_key||linkedTransaction.transaction_date.slice(0,10)!==paidOn)throw invalid();
    }
    await insert('finance_obligation_payments',{obligation_id:mapped('obligations',row.obligation_id),wallet_id:mapped('wallets',row.wallet_id),
      transaction_id:row.transaction_id==null?null:mapped('transactions',row.transaction_id),period_index:row.period_index,paid_on:paidOn,
      amount:row.amount,request_key:row.request_key});
    paymentTotals.set(row.obligation_id,{count:previous.count+1,amount});
  }
  for (const row of data.obligations.filter(row=>row.archived_at)) {
    const paid=paymentTotals.get(row.id) ?? {count:0,amount:0n};
    const item=obligationSummary({
      kind:row.kind,amount:row.amount,installments:row.installments,
      firstDue:row.first_due?.slice(0,10) ?? null,lastDue:row.last_due?.slice(0,10) ?? null,
      recurringPeriods:row.recurring_periods ?? null,stoppedAt:row.stopped_at,paymentCount:paid.count,paidAmount:paid.amount,
    },localFinanceDate());
    if (!canArchiveObligation(item)) throw invalid();
  }
  if(data.walletMovements.some(row=>row.kind==='obligation'&&!usedMovements.has(row.movement_group)))throw invalid();
  const prefs=data.preferences;
  if(!prefs||prefs.currency!=='VND'||!['dots','commas'].includes(prefs.numberStyle)||!Number.isInteger(prefs.cycleStartDay)||prefs.cycleStartDay<1||prefs.cycleStartDay>31||(prefs.defaultPaymentMethod&&!Object.values(methodByKind).includes(prefs.defaultPaymentMethod)))throw invalid();
  const defaultWallet=prefs.defaultWalletId?data.wallets.find(wallet=>wallet.id===prefs.defaultWalletId):null;
  if(prefs.defaultWalletId&&(!defaultWallet||defaultWallet.archived_at||(prefs.defaultPaymentMethod&&methodByKind[defaultWallet.kind]!==prefs.defaultPaymentMethod)))throw invalid();
  await tx.execute(`INSERT INTO user_finance_settings(user_id,number_style,cycle_start_day,default_wallet_id,default_payment_method) VALUES (?,?,?,?,?)
    ON DUPLICATE KEY UPDATE number_style=VALUES(number_style),cycle_start_day=VALUES(cycle_start_day),default_wallet_id=VALUES(default_wallet_id),default_payment_method=VALUES(default_payment_method)`,[user,prefs.numberStyle,prefs.cycleStartDay,defaultWallet?mapped('wallets',defaultWallet.id):null,prefs.defaultPaymentMethod||null]);
  const wallets=await listWallets(tx,user);if(wallets.length)await checkWalletBalances(tx,user,wallets.map(wallet=>wallet.id));
  await tx.execute('INSERT INTO finance_imports(user_id,request_key,payload_hash) VALUES (?,?,?)',[user,requestId,hash]);
  return {replayed:false,wallets:wallets.length,transactions:data.transactions.length,goals:data.goals.length};
}
