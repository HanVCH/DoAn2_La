import { Router } from 'express';
import { ApiError, reply } from '../middleware/errors.js';
import { csrfGuard } from '../middleware/security.js';
import { goalFundingWalletKinds, isFinanceDate, isFinanceId, isVnd, localFinanceDate } from '../../shared/transaction-policy.mjs';
import { lockBudgetOwner } from '../services/budgets.js';
import { getWallet, lockWalletRows } from '../services/wallets.js';
import { validRequestId } from '../services/payment-methods.js';

const projection = `id,name,target_amount AS targetAmount,saved_amount AS savedAmount,
  DATE_FORMAT(due_date,'%Y-%m-%d') AS dueDate,note`;
const ownedGoal = 'user_id=? AND id=? AND deleted_at IS NULL';
const invalid = message=>new ApiError(400,'GOAL_INVALID',message);
const notFound = ()=>new ApiError(404,'GOAL_NOT_FOUND','Không tìm thấy hũ chi tiêu.');
const pastDeadlineMessage = 'Ngày dự kiến hoàn thành phải từ hôm nay trở đi.';
const contributionDelta = "IF(c.direction='deposit',c.amount,-c.amount)";

export function listGoals(db,userId,{preview=false}={}) {
  return db.execute(`SELECT ${projection} FROM finance_goals WHERE user_id=? AND deleted_at IS NULL
    ORDER BY id DESC${preview ? ' LIMIT 5' : ''}`,[userId]);
}

async function listGoalsWithSources(db,userId) {
  const rows = await db.execute(`SELECT ${projection},
    CAST(COALESCE(s.cash,0) AS CHAR) AS cash,
    CAST(COALESCE(s.bank,0) AS CHAR) AS bank,
    CAST(COALESCE(s.other_wallets,0) AS CHAR) AS otherWallets
    FROM finance_goals g
    LEFT JOIN (
      SELECT c.goal_id,
        SUM(IF(w.kind='cash',${contributionDelta},0)) AS cash,
        SUM(IF(w.kind='bank',${contributionDelta},0)) AS bank,
        SUM(IF(w.kind NOT IN ('cash','bank'),${contributionDelta},0)) AS other_wallets
      FROM finance_goal_contributions c JOIN finance_wallets w ON w.user_id=c.user_id AND w.id=c.wallet_id
      WHERE c.user_id=? GROUP BY c.goal_id
    ) s ON s.goal_id=g.id
    WHERE g.user_id=? AND g.deleted_at IS NULL ORDER BY g.id DESC`,[userId,userId]);
  return rows.map(({cash,bank,otherWallets,...goal})=>{
    const unallocated = BigInt(goal.savedAmount)-BigInt(cash)-BigInt(bank)-BigInt(otherWallets);
    return {...goal,savedBySource:{cash,bank,otherWallets,unallocated:unallocated.toString()}};
  });
}

async function getGoal(db,userId,id,{lock=false}={}) {
  if (!isFinanceId(id)) throw notFound();
  const [goal] = await db.execute(`SELECT ${projection} FROM finance_goals WHERE ${ownedGoal}${lock ? ' FOR UPDATE' : ''}`,[userId,id]);
  if (!goal) throw notFound();
  return goal;
}

async function allocations(db,user,id){
  return db.execute(`SELECT c.wallet_id AS walletId,w.name AS wallet,CAST(SUM(${contributionDelta}) AS CHAR) AS amount
    FROM finance_goal_contributions c JOIN finance_wallets w ON w.user_id=c.user_id AND w.id=c.wallet_id
    WHERE c.user_id=? AND c.goal_id=? GROUP BY c.wallet_id,w.name`,[user,id]);
}
async function protectAllocated(db,user,id,value){
  const linked=(await allocations(db,user,id)).reduce((sum,row)=>sum+BigInt(row.amount),0n);
  if(BigInt(value)<linked)throw new ApiError(409,'GOAL_ALLOCATED','Hãy rút tiền đã phân bổ về ví trước khi giảm số tiền đã dành.');
}

export function createGoalsRouter({db,config}) {
  const router = Router();
  router.use((_request,response,next)=>{response.set('Cache-Control','no-store');next();});
  router.get('/',async(request,response)=>{
    reply(response,200,'GOALS_LIST','Danh sách hũ chi tiêu.',await listGoalsWithSources(db,request.authUser.id));
  });
  router.get('/:id',async(request,response)=>{
    reply(response,200,'GOAL_DETAIL','Chi tiết hũ chi tiêu.',await getGoal(db,request.authUser.id,request.params.id));
  });

  async function save(request,response) {
    const {name,targetAmount,savedAmount,dueDate,note} = request.body || {};
    const userId = request.authUser.id;
    const id = request.params.id;
    if (typeof name!=='string' || !name.trim() || name.trim().length>100) throw invalid('Nhập tên hũ từ 1 đến 100 ký tự.');
    if (!isVnd(targetAmount) || targetAmount==='0') throw invalid('Nhập số tiền mục tiêu bằng số nguyên VND lớn hơn 0.');
    if (savedAmount!==undefined && !isVnd(savedAmount)) throw invalid('Nhập số tiền đã dành bằng số nguyên VND không âm.');
    if (!id && savedAmount!==undefined && savedAmount!=='0') throw invalid('Hũ mới bắt đầu với số tiền đã dành là 0đ.');
    if (dueDate!=null && dueDate!=='' && !isFinanceDate(dueDate)) throw invalid('Chọn ngày dự kiến hoàn thành hợp lệ.');
    const pastDeadline = Boolean(dueDate) && dueDate<localFinanceDate();
    if (!id && pastDeadline) throw invalid(pastDeadlineMessage);
    if (note!=null && (typeof note!=='string' || note.length>500)) throw invalid('Ghi chú tối đa 500 ký tự.');

    const goal = await db.transaction(async tx=>{
      await lockBudgetOwner(tx,userId);
      if (!id) {
        await tx.execute('INSERT INTO finance_goals(user_id,name,target_amount,due_date,note) VALUES (?,?,?,?,?)',
          [userId,name.trim(),targetAmount,dueDate || null,note?.trim() || null]);
        const [{id:createdId}] = await tx.execute('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
        return getGoal(tx,userId,createdId);
      }
      const existing = await getGoal(tx,userId,id,{lock:true});
      if (pastDeadline && dueDate!==existing.dueDate) throw invalid(pastDeadlineMessage);
      if(savedAmount!==undefined)await protectAllocated(tx,userId,id,savedAmount);
      await tx.execute(`UPDATE finance_goals SET name=?,target_amount=?,saved_amount=?,due_date=?,note=? WHERE ${ownedGoal}`,[
        name.trim(),targetAmount,savedAmount ?? existing.savedAmount,
        dueDate===undefined ? existing.dueDate : dueDate || null,
        note===undefined ? existing.note : note?.trim() || null,userId,id,
      ]);
      return getGoal(tx,userId,id);
    });
    reply(response,id ? 200 : 201,'GOAL_SAVED','Đã lưu hũ chi tiêu.',goal);
  }

  router.post('/',csrfGuard(config),save);
  router.put('/:id',csrfGuard(config),save);
  router.post('/:id/savings',csrfGuard(config),async(request,response)=>{
    const {amount} = request.body || {};
    if (!isVnd(amount) || amount==='0') throw invalid('Nhập số tiền thêm bằng số nguyên VND lớn hơn 0.');
    const userId = request.authUser.id, id = request.params.id;
    const goal = await db.transaction(async tx=>{
      await lockBudgetOwner(tx,userId);
      const current = await getGoal(tx,userId,id,{lock:true});
      const total = (BigInt(current.savedAmount)+BigInt(amount)).toString();
      if (!isVnd(total)) throw invalid('Tổng số tiền đã dành vượt giới hạn 18 chữ số.');
      await tx.execute(`UPDATE finance_goals SET saved_amount=? WHERE ${ownedGoal}`,[total,userId,id]);
      return getGoal(tx,userId,id);
    });
    reply(response,200,'GOAL_SAVINGS_ADDED','Đã thêm tiền vào hũ.',goal);
  });
  router.put('/:id/savings',csrfGuard(config),async(request,response)=>{
    const {savedAmount} = request.body || {};
    if (!isVnd(savedAmount)) throw invalid('Nhập số tiền đã dành bằng số nguyên VND không âm.');
    const userId = request.authUser.id, id = request.params.id;
    const goal = await db.transaction(async tx=>{
      await lockBudgetOwner(tx,userId);
      await getGoal(tx,userId,id,{lock:true});
      await protectAllocated(tx,userId,id,savedAmount);
      await tx.execute(`UPDATE finance_goals SET saved_amount=? WHERE ${ownedGoal}`,[savedAmount,userId,id]);
      return getGoal(tx,userId,id);
    });
    reply(response,200,'GOAL_SAVINGS_SAVED','Đã cập nhật số tiền đã dành.',goal);
  });
  router.delete('/:id',csrfGuard(config),async(request,response)=>{
    const userId = request.authUser.id, id = request.params.id;
    if (!isFinanceId(id)) throw notFound();
    await db.transaction(async tx=>{
      await lockBudgetOwner(tx,userId);await getGoal(tx,userId,id,{lock:true});
      await tx.execute(`UPDATE finance_goals SET deleted_at=UTC_TIMESTAMP(6) WHERE ${ownedGoal}`,[userId,id]);
    });
    reply(response,200,'GOAL_DELETED','Đã xóa hũ chi tiêu.',{id});
  });
  router.get('/:id/contributions',async(request,response)=>{
    const user=request.authUser.id,id=request.params.id;
    const data=await db.transaction(async tx=>{
      await lockBudgetOwner(tx,user);const goal=await getGoal(tx,user,id);
      const items=await tx.execute(`SELECT c.id,c.direction,c.amount,c.wallet_id AS walletId,w.name AS wallet,w.kind AS walletKind,c.request_key AS requestId,
        DATE_FORMAT(c.entry_date,'%Y-%m-%d') AS date,c.created_at AS createdAt FROM finance_goal_contributions c
        JOIN finance_wallets w ON w.user_id=c.user_id AND w.id=c.wallet_id WHERE c.user_id=? AND c.goal_id=? ORDER BY c.id DESC`,[user,id]);
      return {goal,items,allocations:await allocations(tx,user,id)};
    });
    reply(response,200,'GOAL_CONTRIBUTIONS','Lịch sử phân bổ tiền cho mục tiêu.',data);
  });
  router.post('/:id/contributions',csrfGuard(config),async(request,response)=>{
    const user=request.authUser.id,id=request.params.id,{walletId,amount,direction='deposit',requestId}=request.body||{};
    if(!isFinanceId(walletId)||!isVnd(amount)||amount==='0'||!['deposit','withdraw'].includes(direction)||!validRequestId(requestId))throw invalid('Chọn ví, số tiền và mã yêu cầu hợp lệ.');
    const result=await db.transaction(async tx=>{
      await lockBudgetOwner(tx,user);const goal=await getGoal(tx,user,id,{lock:true});
      const [receipt]=await tx.execute('SELECT goal_id AS goalId,wallet_id AS walletId,amount,direction FROM finance_goal_contributions WHERE user_id=? AND request_key=?',[user,requestId]);
      if(receipt){
        if(receipt.goalId!==id||receipt.walletId!==walletId||receipt.amount!==amount||receipt.direction!==direction)throw new ApiError(409,'GOAL_REQUEST_CONFLICT','Mã yêu cầu đã được dùng cho phân bổ khác.');
        return {goal,replayed:true};
      }
      await lockWalletRows(tx,user,[walletId]);const wallet=await getWallet(tx,user,walletId);
      if(wallet.archivedAt||wallet.kind==='credit')throw invalid('Chọn ví tài sản đang hoạt động.');
      if(direction==='deposit'&&!goalFundingWalletKinds.includes(wallet.kind))throw invalid('Chọn ví tiền mặt hoặc Ví tài khoản để thêm tiền vào hũ.');
      if(direction==='deposit'&&BigInt(wallet.availableBalance)<BigInt(amount))throw new ApiError(409,'WALLET_INSUFFICIENT','Ví không đủ tiền khả dụng để dành cho mục tiêu.');
      if(direction==='withdraw'){
        const allocated=(await allocations(tx,user,id)).find(row=>row.walletId===walletId)?.amount||'0';
        if(BigInt(allocated)<BigInt(amount))throw new ApiError(409,'GOAL_INSUFFICIENT','Chỉ rút tối đa số tiền đã phân bổ từ ví này.');
      }
      const saved=(BigInt(goal.savedAmount)+(direction==='deposit'?1n:-1n)*BigInt(amount)).toString();
      if(!isVnd(saved))throw invalid('Số tiền trong mục tiêu vượt giới hạn cho phép.');
      await tx.execute('INSERT INTO finance_goal_contributions(user_id,goal_id,wallet_id,direction,amount,request_key,entry_date) VALUES (?,?,?,?,?,?,?)',[user,id,walletId,direction,amount,requestId,localFinanceDate()]);
      await tx.execute(`UPDATE finance_goals SET saved_amount=? WHERE ${ownedGoal}`,[saved,user,id]);
      return {goal:await getGoal(tx,user,id),wallet:await getWallet(tx,user,walletId),replayed:false};
    });
    reply(response,result.replayed?200:201,'GOAL_CONTRIBUTION_SAVED',direction==='deposit'?'Đã dành tiền từ ví cho mục tiêu.':'Đã hoàn tiền khả dụng về ví.',result);
  });
  return router;
}
