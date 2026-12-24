import { Router } from 'express';
import { ApiError, reply } from '../middleware/errors.js';
import { csrfGuard } from '../middleware/security.js';
import { isFinanceId, isVnd } from '../../shared/transaction-policy.mjs';
import { currentBudgetMonth, getBudgetPeriod, isBudgetMonth, lockBudgetOwner, reconcileBudgets } from '../services/budgets.js';
import { defaultCategories } from '../services/categories.js';

const invalid = message=>new ApiError(400,'BUDGET_INVALID',message);
export function createBudgetsRouter({db,config}) {
  const router = Router();
  router.use((_request,response,next)=>{response.set('Cache-Control','no-store');next();});
  router.get('/',async(request,response)=>{
    const current = currentBudgetMonth();
    const month = request.query.month ?? current;
    if (!isBudgetMonth(month)) throw invalid('Chọn tháng hợp lệ từ năm 1900.');
    const data = await db.transaction(async tx=>{
      const userId = request.authUser.id;
      await lockBudgetOwner(tx,userId);
      await reconcileBudgets(tx,userId,current);
      return getBudgetPeriod(tx,userId,month);
    });
    reply(response,200,'BUDGETS_LIST','Ngân sách theo tháng.',data);
  });
  router.post('/',csrfGuard(config),async(request,response)=>{
    const {categoryId,categoryName,baseAmount,month,threshold=80,autoRenew=false} = request.body || {};
    const byName=categoryName!==undefined;
    const name=typeof categoryName==='string' ? categoryName.trim().normalize('NFC') : '';
    if (byName ? categoryId!==undefined || !name || [...name].length>80 || /[\u0000-\u001f\u007f]/.test(name) : !isFinanceId(categoryId)) throw invalid('Nhập tên danh mục chi hợp lệ, tối đa 80 ký tự.');
    if (!isVnd(baseAmount) || baseAmount==='0') throw invalid('Hạn mức phải là số nguyên VND lớn hơn 0.');
    if (!isBudgetMonth(month)) throw invalid('Chọn tháng hợp lệ từ năm 1900.');
    if (!Number.isInteger(threshold) || threshold<1 || threshold>100) throw invalid('Ngưỡng cảnh báo phải từ 1% đến 100%.');
    if (typeof autoRenew!=='boolean') throw invalid('Tùy chọn tự động gia hạn không hợp lệ.');
    const userId = request.authUser.id;
    const current = currentBudgetMonth();
    let data;
    try {
      data = await db.transaction(async tx=>{
        await lockBudgetOwner(tx,userId);
        let resolvedCategoryId=categoryId;
        if (byName) {
          const [existing]=await tx.execute("SELECT id,hidden_at FROM finance_categories WHERE user_id=? AND kind='expense' AND name=?",[userId,name]);
          if (existing?.hidden_at) throw invalid('Danh mục này đã được ẩn. Hãy hiện lại trong Cài đặt hoặc nhập tên khác.');
          if (existing) resolvedCategoryId=existing.id;
          else {
            const standard=defaultCategories.find(item=>item.kind==='expense' && item.name.localeCompare(name,'vi',{sensitivity:'base'})===0);
            const [usedDefault]=standard ? await tx.execute('SELECT id FROM finance_categories WHERE user_id=? AND default_key=?',[userId,standard.key]) : [];
            await tx.execute("INSERT INTO finance_categories(user_id,kind,name,icon,default_key) VALUES (?,'expense',?,?,?)",[userId,name,standard?.icon || 'tag',usedDefault ? null : standard?.key || null]);
            [{id:resolvedCategoryId}]=await tx.execute('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
          }
        }
        const [category] = await tx.execute("SELECT id FROM finance_categories WHERE user_id=? AND id=? AND kind='expense' AND hidden_at IS NULL",[userId,resolvedCategoryId]);
        if (!category) throw invalid('Chọn danh mục chi thuộc tài khoản của bạn.');
        await tx.execute(`INSERT INTO finance_budgets(user_id,category_id,period,base_amount,threshold,auto_renew)
          VALUES (?,?,?,?,?,?)`,[userId,resolvedCategoryId,month+'-01',baseAmount,threshold,Number(autoRenew)]);
        await reconcileBudgets(tx,userId,current);
        return getBudgetPeriod(tx,userId,month);
      });
    } catch (error) {
      if (error.code==='ER_DUP_ENTRY') throw new ApiError(409,'BUDGET_EXISTS','Danh mục này đã có ngân sách trong tháng đã chọn.');
      throw error;
    }
    reply(response,201,'BUDGET_SAVED','Đã tạo ngân sách.',data);
  });
  return router;
}
