import { ApiError } from '../middleware/errors.js';
import { obligationBalances } from './obligation-balances.js';

export const walletKinds = ['cash','bank','ewallet','credit'];
export const movementKinds = ['income','expense','transfer','adjustment','payment','obligation'];
export const isSignedVnd = value=>typeof value==='string' && /^(?:0|-?[1-9]\d{0,17})$/.test(value);
const transactionDelta = "IF((t.kind='income')=(w.kind='credit'),-t.amount,t.amount)";
const walletFields = `w.id,w.name,w.kind,w.opening_amount AS openingAmount,w.credit_limit AS creditLimit,
  DATE_FORMAT(w.payment_due,'%Y-%m-%d') AS paymentDue,w.note,w.archived_at AS archivedAt,
  w.bank_name AS bankName,w.currency,w.created_at AS createdAt`;

export async function listWallets(db,user,ids,{asOf}={}) {
  const filter = ids?.length ? ` AND w.id IN (${ids.map(()=>'?').join(',')})` : '';
  const rows = await db.execute(`SELECT ${walletFields},CAST(w.opening_amount
    +COALESCE((SELECT SUM(${transactionDelta}) FROM finance_transactions t
      WHERE t.user_id=w.user_id AND t.wallet_id=w.id AND t.deleted_at IS NULL${asOf ? ' AND t.transaction_date<=?' : ''}),0)
    +COALESCE((SELECT SUM(m.delta) FROM finance_wallet_movements m
      WHERE m.user_id=w.user_id AND m.wallet_id=w.id${asOf ? ' AND m.movement_date<=?' : ''}),0) AS CHAR) AS balance
    FROM finance_wallets w WHERE w.user_id=?${filter} ORDER BY w.name,w.id`,[...(asOf ? [asOf,asOf] : []),user,...(ids ?? [])]);
  const [transactions,movements,reservations,used]=await Promise.all([
    db.execute(`SELECT wallet_id,CAST(SUM(IF(kind='income',amount,0)) AS CHAR) AS received,CAST(SUM(IF(kind='expense',amount,0)) AS CHAR) AS sent
      FROM finance_transactions WHERE user_id=? AND deleted_at IS NULL${asOf?' AND transaction_date<=?':''} GROUP BY wallet_id`,[user,...(asOf?[asOf]:[])]),
    db.execute(`SELECT wallet_id,CAST(SUM(GREATEST(delta,0)) AS CHAR) AS received,CAST(SUM(GREATEST(-delta,0)) AS CHAR) AS sent
      FROM finance_wallet_movements WHERE user_id=?${asOf?' AND movement_date<=?':''} GROUP BY wallet_id`,[user,...(asOf?[asOf]:[])]),
    db.execute(`SELECT c.wallet_id,CAST(SUM(IF(c.direction='deposit',c.amount,-c.amount)) AS CHAR) AS reserved
      FROM finance_goal_contributions c JOIN finance_goals g ON g.user_id=c.user_id AND g.id=c.goal_id
      WHERE c.user_id=? AND ${asOf?'(g.deleted_at IS NULL OR DATE(g.deleted_at+INTERVAL 7 HOUR)>?) AND c.entry_date<=?':'g.deleted_at IS NULL'} GROUP BY c.wallet_id`,[user,...(asOf?[asOf,asOf]:[])]),
    db.execute(`SELECT wallet_id FROM finance_transactions WHERE user_id=? UNION SELECT wallet_id FROM finance_wallet_movements WHERE user_id=?
      UNION SELECT wallet_id FROM finance_goal_contributions WHERE user_id=?`,[user,user,user]),
  ]);
  const indexed=items=>new Map(items.map(item=>[item.wallet_id,item]));
  const tx=indexed(transactions),mv=indexed(movements),reserved=indexed(reservations),usedIds=new Set(used.map(item=>item.wallet_id));
  return rows.map(wallet=>{
    const reservedAmount=reserved.get(wallet.id)?.reserved || '0';
    const remaining=wallet.kind==='credit' ? BigInt(wallet.creditLimit)-BigInt(wallet.balance) : BigInt(wallet.balance)-BigInt(reservedAmount);
    return {...wallet,reservedAmount,availableBalance:(wallet.kind==='credit'&&remaining<0n?0n:remaining).toString(),
      receivedTotal:(BigInt(tx.get(wallet.id)?.received || '0')+BigInt(mv.get(wallet.id)?.received || '0')).toString(),
      sentTotal:(BigInt(tx.get(wallet.id)?.sent || '0')+BigInt(mv.get(wallet.id)?.sent || '0')).toString(),
      canDelete:wallet.openingAmount==='0'&&!usedIds.has(wallet.id),
      ...(wallet.kind==='credit'?{creditAvailable:(remaining>0n?remaining:0n).toString()}:{})};
  });
}

export async function lockWalletRows(tx,user,ids) {
  const sorted=[...new Set(ids)].sort((a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0);
  const rows=await tx.execute(`SELECT id FROM finance_wallets WHERE user_id=? AND id IN (${sorted.map(()=>'?').join(',')}) ORDER BY id FOR UPDATE`,[user,...sorted]);
  if(rows.length!==sorted.length)throw new ApiError(404,'WALLET_NOT_FOUND','Không tìm thấy ví thuộc tài khoản của bạn.');
}

export function assetAllocation(wallets) {
  return [['cash','Tiền mặt'],['bank','Ví tài khoản'],['ewallet','Ví điện tử']].map(([kind,label])=>{
    const items=wallets.filter(wallet=>wallet.kind===kind);
    const total=key=>items.reduce((sum,item)=>sum+BigInt(item[key]),0n).toString();
    return {kind,label,balance:total('balance'),reserved:total('reservedAmount'),available:total('availableBalance')};
  });
}

export async function walletPosition(db,user,wallets,options={}) {
  let assets = 0n, credit = 0n;
  for (const wallet of wallets) {
    if (wallet.kind==='credit') credit += BigInt(wallet.balance);
    else assets += BigInt(wallet.balance);
  }
  const obligations=await obligationBalances(db,user,options);
  const debt=credit+BigInt(obligations.borrow)+BigInt(obligations.installment);
  return {
    totals:{assets:assets.toString(),debt:debt.toString(),net:(assets-debt).toString()},
    debtBreakdown:{credit:credit.toString(),...obligations},
  };
}

export async function getWallet(db,user,id) {
  const [wallet] = await listWallets(db,user,[id]);
  if (!wallet) throw new ApiError(404,'WALLET_NOT_FOUND','Không tìm thấy ví.');
  return wallet;
}

export async function checkWalletBalances(tx,user,ids) {
  for (const wallet of await listWallets(tx,user,ids)) {
    if (wallet.archivedAt && wallet.balance!=='0') throw new ApiError(409,'WALLET_ARCHIVED','Hãy khôi phục ví đã lưu trữ trước khi thay đổi số dư.');
    if (wallet.kind==='credit' && BigInt(wallet.balance)<0n) throw new ApiError(409,'WALLET_NEGATIVE_DEBT','Thao tác sẽ làm dư nợ thẻ âm. Hãy kiểm tra các khoản thanh toán và hoàn tiền đã ghi.');
    if(wallet.kind!=='credit' && (wallet.kind==='bank'||BigInt(wallet.reservedAmount)>0n) && BigInt(wallet.availableBalance)<0n) {
      throw new ApiError(409,'WALLET_INSUFFICIENT','Ví không đủ tiền khả dụng. Tiền đã phân bổ cho mục tiêu không thể chi tiếp.');
    }
  }
}

export async function walletHistory(db,user,wallet,{from,to,kind,page}) {
  const entries = `SELECT t.transaction_date AS day,CAST(${transactionDelta} AS CHAR) AS delta,
      t.kind,t.id,t.note,COALESCE(c.name,'Chưa phân loại') AS description,0 AS source,
      (SELECT MIN(h.changed_at) FROM finance_transaction_history h WHERE h.user_id=t.user_id AND h.transaction_id=t.id) AS recorded
    FROM finance_transactions t JOIN finance_wallets w ON w.user_id=t.user_id AND w.id=t.wallet_id
    LEFT JOIN finance_categories c ON c.user_id=t.user_id AND c.id=t.category_id AND c.kind=t.kind
    WHERE t.user_id=? AND t.wallet_id=? AND t.deleted_at IS NULL AND t.transaction_date<=?
    UNION ALL
    SELECT m.movement_date,CAST(m.delta AS CHAR),m.kind,m.id,m.note,w.name,1,m.created_at
    FROM finance_wallet_movements m LEFT JOIN finance_wallets w ON w.user_id=m.user_id AND w.id=m.related_wallet_id
    WHERE m.user_id=? AND m.wallet_id=? AND m.movement_date<=?`;
  const rows = await db.execute(`SELECT DATE_FORMAT(e.day,'%Y-%m-%d') AS date,e.delta,e.kind,e.note,e.description
    FROM (${entries}) e ORDER BY e.day,e.recorded,e.source,e.id`,[user,wallet.id,to,user,wallet.id,to]);
  let opening = BigInt(wallet.openingAmount), running = opening;
  const daily = new Map(), matches = [];
  for (const row of rows) {
    running += BigInt(row.delta);
    if (row.date<from) {
      opening = running;
      continue;
    }
    daily.set(row.date,running.toString());
    if (!kind || row.kind===kind) matches.push({...row,balance:running.toString()});
  }
  const size = 20, pages = Math.max(1,Math.ceil(matches.length/size));
  const current = Math.min(page,pages);
  return {wallet,from,to,opening:opening.toString(),closing:running.toString(),page:current,pages,
    daily:[...daily].map(([date,balance])=>({date,balance})),items:matches.reverse().slice((current-1)*size,current*size)};
}
