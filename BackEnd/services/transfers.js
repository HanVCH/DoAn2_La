import { ApiError } from '../middleware/errors.js';
import { isFinanceDate, isFinanceId } from '../../shared/transaction-policy.mjs';

export async function listTransfers(db,user,{from,to,walletId,q='',status='',page='1'}={}) {
  const where=["s.user_id=?","s.kind='transfer'","s.delta<0"],params=[user];
  if(from!==undefined&&from!==''){if(!isFinanceDate(from))throw invalid();where.push('s.movement_date>=?');params.push(from);}
  if(to!==undefined&&to!==''){if(!isFinanceDate(to))throw invalid();where.push('s.movement_date<=?');params.push(to);}
  if(from&&to&&from>to)throw invalid();
  if(walletId){if(!isFinanceId(walletId))throw invalid();where.push('(s.wallet_id=? OR s.related_wallet_id=?)');params.push(walletId,walletId);}
  if(typeof q!=='string'||q.length>500||!['','completed'].includes(status)||typeof page!=='string'||!/^[1-9]\d{0,7}$/.test(page))throw invalid();
  if(q){where.push('LOCATE(?,s.note)>0');params.push(q);}
  const joins=`FROM finance_wallet_movements s JOIN finance_wallet_movements d ON d.user_id=s.user_id AND d.operation_key=s.operation_key
    AND d.wallet_id=s.related_wallet_id AND d.related_wallet_id=s.wallet_id AND d.kind='transfer' AND d.delta=-s.delta
    JOIN finance_wallets a ON a.user_id=s.user_id AND a.id=s.wallet_id JOIN finance_wallets b ON b.user_id=s.user_id AND b.id=s.related_wallet_id`;
  const [count]=await db.execute(`SELECT COUNT(*) AS total ${joins} WHERE ${where.join(' AND ')}`,params);
  const total=Number(count.total),pages=Math.max(1,Math.ceil(total/15)),current=Math.min(Number(page),pages);
  const items=await db.execute(`SELECT s.operation_key AS requestId,'TRANSFER' AS kind,'completed' AS status,s.wallet_id AS sourceId,
    s.related_wallet_id AS destinationId,a.name AS source,b.name AS destination,CAST(-s.delta AS CHAR) AS amount,
    DATE_FORMAT(s.movement_date,'%Y-%m-%d') AS date,s.note,s.created_at AS createdAt ${joins}
    WHERE ${where.join(' AND ')} ORDER BY s.movement_date DESC,s.id DESC LIMIT ? OFFSET ?`,[...params,15,(current-1)*15]);
  return {items,total,pages,page:current};
}
const invalid=()=>new ApiError(400,'TRANSFER_INVALID','Bộ lọc chuyển tiền không hợp lệ.');
