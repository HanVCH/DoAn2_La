import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startFixture, createClient, register, account } from '../support/fixture.mjs';
import { localFinanceDate } from '../../shared/transaction-policy.mjs';

async function data(response,status=200){
  const body=await response.json();
  assert.equal(response.status,status,JSON.stringify(body));
  return body.data;
}

async function verified(f,index){
  const client=createClient(f.base);
  const email=`bank-${index}@gmail.com`;
  const login={type:'email',identifier:email,password:account.password};
  await client.init();
  assert.equal((await register(client,{...account,email,phone:`090571200${index}`})).status,201);
  await data(await client.post('/api/auth/login',login));
  await data(await client.put('/api/onboarding/profile',{fullName:'Nguyễn Văn An',birthDate:'2000-02-29',hometown:'Đà Nẵng',monthlyIncome:'0',usagePurpose:'track_expenses',usagePurposeNote:''}));
  const {challengeId}=await data(await client.post('/api/onboarding/verification/send',{channel:'email'}));
  const otp=f.messages.findLast(message=>message.to.includes(email)).text.match(/Mã xác thực email tài khoản LÁ: (\d{6})/)[1];
  await data(await client.post('/api/onboarding/verification/confirm',{challengeId,otp}));
  await data(await client.post('/api/onboarding/complete',{}));
  return {client,login};
}

test('bank wallets reconcile transfers, goals, budgets and reports; backup restores into the receiving account',async t=>{
  const f=await startFixture();t.after(()=>f.close());
  const {client,login}=await verified(f,1),{client:other}=await verified(f,2);
  const wallet=(name,kind,openingAmount)=>client.post('/api/wallets',{name,kind,openingAmount,bankName:kind==='bank'?name:''}).then(r=>data(r,201));
  const a=await wallet('Ngân hàng A','bank','5000000'),b=await wallet('Ngân hàng B','bank','0'),cash=await wallet('Ví tiền túi','cash','2000000');
  assert.ok(a.createdAt);assert.equal(a.bankName,'Ngân hàng A');
  await data(await client.post('/api/transactions/options',{resource:'starter'}),201);
  const {categories}=await data(await client.get('/api/transactions/options'));
  const income=categories.find(x=>x.kind==='income'),food=categories.find(x=>x.defaultKey==='food');
  const date=localFinanceDate(),month=date.slice(0,7);
  const tx={kind:'income',amount:'3000000',walletId:a.id,categoryId:income.id,date,paymentMethod:'BANK_TRANSFER',requestId:randomUUID()};
  const api='/api/transactions';
  const initial=await data(await client.post(api,tx),201);
  assert.equal((await data(await client.post(api,tx),201)).id,initial.id);
  assert.equal((await client.post(api,{...tx,requestId:randomUUID(),walletId:cash.id})).status,400);
  await data(await client.post('/api/budgets',{categoryId:food.id,month,baseAmount:'2000000',threshold:80,autoRenew:false}),201);
  const expense={...tx,kind:'expense',amount:'500000',categoryId:food.id,requestId:randomUUID()};
  const bill=await data(await client.post(api,expense),201);
  const wallets=()=>client.get('/api/wallets').then(r=>data(r));
  const balance=async id=>(await wallets()).items.find(wallet=>wallet.id===id);
  assert.equal((await balance(a.id)).balance,'7500000');
  await data(await client.put(`${api}/${bill.id}`,{...expense,walletId:b.id,amount:'1'}),409);
  assert.equal((await balance(a.id)).balance,'7500000');
  await data(await client.put(`${api}/${bill.id}`,{...expense,amount:'200000'}));
  const before=(await wallets()).totals.net;
  const transfer=(sourceId,destinationId,amount,requestId=randomUUID())=>({sourceId,destinationId,amount,requestId,date,note:'Chuyển nội bộ'});
  const path='/api/wallets/operations/transfer',first=transfer(cash.id,a.id,'1000000');
  await data(await client.post(path,first),201);
  await data(await client.post(path,first));
  const attempts=await Promise.all([client.post(path,transfer(a.id,b.id,'6000000')),client.post(path,transfer(a.id,b.id,'6000000'))]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[201,409]);
  assert.equal((await wallets()).totals.net,before);
  assert.equal((await client.post(path,transfer(a.id,b.id,'999999999'))).status,409);
  assert.equal((await other.post(path,transfer(a.id,b.id,'1'))).status,404);
  const report=await data(await client.get(`/api/reports?month=${month}&paymentMethod=BANK_TRANSFER&walletId=${a.id}`));
  assert.equal(report.totals.income,'3000000');assert.equal(report.totals.expense,'200000');
  assert.equal(report.budgets.items[0].spent,'200000');assert.equal(report.transfers.total,2);
  assert.equal(report.balanceHistory.closing,'2800000');assert.equal(report.assetAllocation.find(row=>row.kind==='bank').balance,'8800000');
  const goal=await data(await client.post('/api/goals',{name:'Du lịch',targetAmount:'3000000'}),201);
  const contributionPath=`/api/goals/${goal.id}/contributions`;
  const contribution={walletId:a.id,direction:'deposit',amount:'1000000',requestId:randomUUID()};
  await data(await client.post(contributionPath,contribution),201);
  await data(await client.post(contributionPath,contribution));
  const history=await data(await client.get(contributionPath));
  assert.equal(history.items[0].walletKind,'bank');
  const [fundedGoal]=await data(await client.get('/api/goals'));
  assert.deepEqual(fundedGoal.savedBySource,{cash:'0',bank:'1000000',otherWallets:'0',unallocated:'0'});
  assert.equal((await balance(a.id)).availableBalance,'1800000');
  assert.equal((await wallets()).totals.net,before);
  assert.equal((await client.post(path,transfer(a.id,b.id,'2000000'))).status,409);
  await data(await client.post(contributionPath,{...contribution,direction:'withdraw',amount:'500000',requestId:randomUUID()}),201);
  assert.equal((await balance(a.id)).availableBalance,'2300000');
  const [updatedGoal]=await data(await client.get('/api/goals'));
  assert.deepEqual(updatedGoal.savedBySource,{cash:'0',bank:'500000',otherWallets:'0',unallocated:'0'});
  assert.equal((await other.get(contributionPath)).status,404);
  await data(await client.delete(`${api}/${bill.id}`,{}));
  await data(await client.put('/api/settings/preferences',{numberStyle:'commas',cycleStartDay:1,defaultWalletId:a.id,defaultPaymentMethod:'BANK_TRANSFER'}));
  await data(await client.post('/api/auth/logout',{}));
  await data(await client.post('/api/auth/login',login));
  assert.equal((await balance(a.id)).balance,'3000000');
  const backup=await (await client.get('/api/settings/backup')).json();
  const restore={backup,requestId:randomUUID(),confirm:true};
  const invalid=structuredClone(restore);invalid.backup.data.walletMovements.pop();
  assert.equal((await other.post('/api/settings/restore',invalid)).status,400);
  assert.equal((await data(await other.get('/api/wallets'))).items.length,0);
  await data(await other.post('/api/settings/restore',restore));
  assert.equal((await data(await other.post('/api/settings/restore',restore))).replayed,true);
  const copies=(await data(await other.get('/api/wallets'))).items;
  const copy=copies.find(wallet=>wallet.name===a.name);
  assert.notEqual(copy.id,a.id);assert.equal(copy.balance,'3000000');assert.equal(copy.availableBalance,'2500000');
  assert.equal((await data(await other.get('/api/settings'))).preferences.defaultWalletId,copy.id);
});

test('new goal deposits use cash or bank and legacy wallet allocations can be withdrawn',async t=>{
  const f=await startFixture();t.after(()=>f.close());
  const {client}=await verified(f,3);
  async function createWallet(name,kind) {
    return data(await client.post('/api/wallets',{name,kind,openingAmount:'100000'}),201);
  }
  const cash=await createWallet('Tiền mặt tiết kiệm','cash');
  const legacy=await createWallet('Ví điện tử cũ','ewallet');
  const goal=await data(await client.post('/api/goals',{name:'Quỹ dự phòng',targetAmount:'300000'}),201);
  const path=`/api/goals/${goal.id}/contributions`;
  const deposit=walletId=>({walletId,amount:'50000',requestId:randomUUID()});
  assert.equal((await client.post(path,deposit(legacy.id))).status,400);
  const deposited=await data(await client.post(path,deposit(cash.id)),201);
  assert.equal(deposited.wallet.availableBalance,'50000');
  assert.equal(deposited.goal.savedAmount,'50000');
  // Seed a contribution recorded before the new source rule.
  await f.db.transaction(async tx=>{
    await tx.execute(`INSERT INTO finance_goal_contributions(user_id,goal_id,wallet_id,direction,amount,request_key,entry_date)
      SELECT user_id,id,?,'deposit',50000,?,? FROM finance_goals WHERE id=?`,[legacy.id,randomUUID(),localFinanceDate(),goal.id]);
    await tx.execute('UPDATE finance_goals SET saved_amount=saved_amount+50000 WHERE id=?',[goal.id]);
  });
  const history=await data(await client.get(path));
  assert.deepEqual(history.items.map(item=>item.walletKind),['ewallet','cash']);
  const [beforeWithdrawal]=await data(await client.get('/api/goals'));
  assert.deepEqual(beforeWithdrawal.savedBySource,{cash:'50000',bank:'0',otherWallets:'50000',unallocated:'0'});
  const withdrawn=await data(await client.post(path,{...deposit(legacy.id),direction:'withdraw'}),201);
  assert.equal(withdrawn.goal.savedAmount,'50000');
  assert.equal(withdrawn.wallet.availableBalance,'100000');
  await data(await client.post(`/api/goals/${goal.id}/savings`,{amount:'20000'}));
  const [withManualSavings]=await data(await client.get('/api/goals'));
  assert.equal(withManualSavings.savedAmount,'70000');
  assert.deepEqual(withManualSavings.savedBySource,{cash:'50000',bank:'0',otherWallets:'0',unallocated:'20000'});
});

test('obligations separate principal from cashflow, advance actual schedules and restore history',async t=>{
  const f=await startFixture();t.after(()=>f.close());
  const {client}=await verified(f,4),{client:other}=await verified(f,5);
  const api='/api/obligations',today=localFinanceDate();
  const wallet=await data(await client.post('/api/wallets',{name:'Ví nghĩa vụ',kind:'bank',openingAmount:'10000000'}),201);
  await data(await client.post('/api/transactions/options',{resource:'starter'}),201);
  const {categories}=await data(await client.get('/api/transactions/options'));
  const categoryId=categories.find(item=>item.kind==='expense').id;
  const make=async fields=>(await data(await client.post(api,{
    firstDue:'2024-01-31',amount:'100000',title:'Khoản mẫu',requestId:randomUUID(),...fields,
  }),201)).item;
  const balance=async()=> (await data(await client.get('/api/wallets'))).items.find(item=>item.id===wallet.id).balance;
  const ledger=async()=> (await data(await client.get('/api/transactions'))).items;
  const payBody=(fields={})=>({walletId:wallet.id,amount:'50000',date:today,periodIndex:0,requestId:randomUUID(),...fields});
  const pay=(item,body)=>client.post(`${api}/${item.id}/payments`,body);

  const borrow=await make({kind:'borrow',title:'Vay An',counterparty:'An',openingWalletId:wallet.id});
  const lend=await make({kind:'lend',title:'Cho Bình mượn',counterparty:'Bình',openingWalletId:wallet.id,firstDue:null});
  assert.equal(lend.firstDue,null);
  assert.equal(lend.status,'undated');
  assert.equal(lend.canPay,true);
  assert.deepEqual(await data(await client.get(`${api}/reminders`)),{overdue:1,soon:0});
  for (const kind of ['borrow','installment','recurring']) {
    const response=await client.post(api,{kind,title:'Thiếu ngày',counterparty:'An',amount:'100000',installments:2,requestId:randomUUID()});
    assert.equal(response.status,400);
  }
  assert.equal(await balance(),'10000000');
  assert.deepEqual(await ledger(),[]);
  const withLoan=await data(await client.get('/api/wallets'));
  assert.deepEqual(withLoan.totals,{assets:'10000000',debt:'100000',net:'9900000'});
  assert.deepEqual(withLoan.debtBreakdown,{credit:'0',borrow:'100000',installment:'0',receivable:'100000'});
  const yesterday=localFinanceDate(new Date(Date.now()-86_400_000));
  const pastOverview=await data(await client.get(`/api/finance/summary?from=${yesterday}&to=${yesterday}`));
  assert.equal(pastOverview.walletTotals.debt,'0');
  assert.equal((await other.get(`${api}/${borrow.id}`)).status,404);
  assert.equal((await other.post(`${api}/${lend.id}/payments`,payBody())).status,404);
  const repayment=payBody();
  assert.equal((await data(await pay(borrow,repayment),201)).item.remaining,'50000');
  assert.equal((await data(await client.get('/api/wallets'))).totals.debt,'50000');
  assert.equal((await client.put(`${api}/${borrow.id}/archive`,{archived:true})).status,409);
  assert.equal((await client.delete(`${api}/${borrow.id}`,{})).status,409);
  assert.equal((await data(await pay(borrow,repayment))).replayed,true);
  assert.equal((await pay(borrow,payBody())).status,409);
  assert.equal((await pay(borrow,payBody({periodIndex:1,amount:'50001'}))).status,400);
  const partiallyCollected=(await data(await pay(lend,payBody({amount:'40000'})),201)).item;
  assert.equal(partiallyCollected.remaining,'60000');
  assert.equal(partiallyCollected.status,'undated');
  assert.equal((await data(await pay(lend,payBody({amount:'60000',periodIndex:1})),201)).item.status,'paid');
  assert.equal(await balance(),'10050000');
  assert.deepEqual(await ledger(),[]);

  const installment=await make({kind:'installment',installments:2,title:'Máy tính'});
  const fee=await make({kind:'recurring',title:'Internet'});
  assert.deepEqual(await data(await client.get(`${api}/reminders`)),{overdue:3,soon:0});
  assert.deepEqual(await ledger(),[]);
  const current=await data(await client.get('/api/finance/summary'));
  assert.deepEqual(current.walletTotals,{assets:'10050000',debt:'250000',net:'9800000'});
  assert.deepEqual(current.debtBreakdown,{credit:'0',borrow:'50000',installment:'200000',receivable:'0'});
  const first=await data(await pay(installment,payBody({amount:'100000',categoryId})),201);
  assert.equal(first.item.nextDue,'2024-02-29');
  const afterInstallment=await data(await client.get(`/api/reports?month=${today.slice(0,7)}`));
  assert.equal(afterInstallment.walletTotals.debt,'150000');
  assert.equal(afterInstallment.walletTotals.net,current.walletTotals.net);
  assert.equal(afterInstallment.totals.expense,'100000');
  assert.equal((await data(await pay(installment,payBody({periodIndex:1,amount:'100000',categoryId})),201)).item.status,'paid');
  const archivedInstallment=await data(await client.put(`${api}/${installment.id}/archive`,{archived:true}));
  assert.ok(archivedInstallment.archivedAt);
  assert.equal((await data(await client.get(`${api}/${installment.id}`))).payments.length,2);
  assert.equal((await client.delete(`${api}/${installment.id}`,{})).status,409);
  const monthly=await data(await pay(fee,payBody({amount:'125000',categoryId})),201);
  assert.equal(monthly.item.nextDue,'2024-02-29');
  const [expense]=await ledger();
  assert.equal(expense.amount,'125000');
  assert.equal((await client.delete('/api/transactions/'+expense.id,{})).status,409);
  const stopped=await data(await client.post(`${api}/${fee.id}/stop`,{}));
  assert.equal(stopped.status,'stopped');
  assert.equal(stopped.nextDue,null);
  assert.equal((await pay(fee,payBody({periodIndex:1,categoryId}))).status,409);
  assert.ok((await data(await client.put(`${api}/${fee.id}/archive`,{archived:true}))).archivedAt);
  assert.equal((await client.post(`${api}/${fee.id}/resume`,{})).status,400);
  const restoredFee=await data(await client.put(`${api}/${fee.id}/archive`,{archived:false}));
  assert.equal(restoredFee.archivedAt,null);
  assert.equal(restoredFee.status,'stopped');
  assert.equal((await other.post(`${api}/${fee.id}/resume`,{})).status,404);
  const resumed=await data(await client.post(`${api}/${fee.id}/resume`,{}));
  assert.equal(resumed.status,'overdue');
  assert.equal(resumed.nextDue,monthly.item.nextDue);
  assert.equal(resumed.paymentCount,1);
  assert.equal((await data(await client.post(`${api}/${fee.id}/resume`,{}))).paymentCount,1);
  assert.deepEqual(await data(await client.get(`${api}/reminders`)),{overdue:2,soon:0});
  assert.equal(await balance(),'9725000');
  const walletHistory=await data(await client.get(`/api/wallets/${wallet.id}/history?from=${today}&to=${today}&kind=obligation`));
  assert.equal(walletHistory.items.length,5);
  const mistakenInput={kind:'borrow',title:'Khoản nhập nhầm',counterparty:'An',amount:'75000',firstDue:today,requestId:randomUUID()};
  const mistaken=(await data(await client.post(api,mistakenInput),201)).item;
  assert.equal((await data(await client.get('/api/wallets'))).totals.debt,'125000');
  assert.equal((await other.delete(`${api}/${mistaken.id}`,{})).status,404);
  await data(await client.delete(`${api}/${mistaken.id}`,{}));
  await data(await client.delete(`${api}/${mistaken.id}`,{}));
  assert.equal((await client.get(`${api}/${mistaken.id}`)).status,404);
  assert.equal((await client.post(api,mistakenInput)).status,409);
  assert.equal((await data(await client.get('/api/wallets'))).totals.debt,'50000');

  const backup=await (await client.get('/api/settings/backup')).json();
  assert.equal(backup.data.obligations.some(item=>item.id===mistaken.id),false);
  await data(await other.post('/api/settings/restore',{backup,confirm:true,requestId:randomUUID()}));
  const restoredItems=(await data(await other.get(api))).items;
  const restored=restoredItems.find(item=>item.title==='Vay An');
  assert.equal(restored.remaining,'50000');
  assert.equal((await data(await other.get(`${api}/${restored.id}`))).payments.length,1);
  const restoredLoan=restoredItems.find(item=>item.title==='Cho Bình mượn');
  assert.equal(restoredLoan.firstDue,null);
  assert.equal(restoredLoan.status,'paid');
  assert.ok(restoredItems.find(item=>item.title==='Máy tính').archivedAt);
  const restoredWallets=await data(await other.get('/api/wallets'));
  assert.equal(restoredWallets.debtBreakdown.borrow,'50000');
  assert.equal(restoredWallets.totals.net,'9675000');
});

test('recurring fees stop at the selected count or final date, including after prior payments',async t=>{
  const f=await startFixture();t.after(()=>f.close());
  const {client}=await verified(f,6),{client:other}=await verified(f,7);
  const api='/api/obligations',today=localFinanceDate();
  const wallet=await data(await client.post('/api/wallets',{name:'Ví phí tháng',kind:'bank',openingAmount:'1000000'}),201);
  await data(await client.post('/api/transactions/options',{resource:'starter'}),201);
  const {categories}=await data(await client.get('/api/transactions/options'));
  const categoryId=categories.find(item=>item.kind==='expense').id;
  const make=(title,end)=>client.post(api,{kind:'recurring',title,amount:'100000',firstDue:'2024-01-31',requestId:randomUUID(),...end});
  const pay=(id,periodIndex)=>client.post(`${api}/${id}/payments`,{
    amount:'100000',date:today,walletId:wallet.id,categoryId,periodIndex,requestId:randomUUID(),
  });
  const change=(id,body)=>client.put(`${api}/${id}/end`,body);
  assert.equal((await make('Mốc trùng tháng',{lastDue:'2024-01-30'})).status,400);
  assert.equal((await make('Hai mốc cùng lúc',{recurringPeriods:2,lastDue:'2024-02-15'})).status,400);
  const {item:limited}=await data(await make('Gói hai kỳ',{recurringPeriods:2}),201);
  assert.equal(limited.finalDue,'2024-02-29');
  assert.equal(limited.periodsRemaining,2);
  const first=(await data(await pay(limited.id,0),201)).item;
  assert.equal(first.periodsRemaining,1);
  assert.equal((await change(limited.id,{paymentCount:0,recurringPeriods:1})).status,409);
  assert.equal((await change(limited.id,{paymentCount:1,lastDue:'2024-01-31'})).status,400);
  const extended=await data(await change(limited.id,{paymentCount:1,recurringPeriods:2}));
  assert.equal(extended.totalPeriods,3);
  assert.equal(extended.periodsRemaining,2);
  assert.equal(extended.finalDue,'2024-03-31');
  const dated=await data(await change(limited.id,{paymentCount:1,lastDue:'2024-03-15'}));
  assert.equal(dated.nextDue,'2024-02-29');
  assert.equal((await data(await pay(limited.id,1),201)).item.nextDue,'2024-03-15');
  const completed=(await data(await pay(limited.id,2),201)).item;
  assert.equal(completed.status,'paid');
  assert.equal(completed.periodsRemaining,0);
  assert.equal(completed.nextDue,null);
  assert.equal((await pay(limited.id,3)).status,409);
  assert.equal((await client.post(`${api}/${limited.id}/resume`,{})).status,400);
  const {item:endsEarly}=await data(await make('Kỳ cuối riêng',{lastDue:'2024-02-15'}),201);
  assert.equal((await data(await pay(endsEarly.id,0),201)).item.nextDue,'2024-02-15');
  assert.equal((await data(await pay(endsEarly.id,1),201)).item.status,'paid');
  assert.deepEqual(await data(await client.get(`${api}/reminders`)),{overdue:0,soon:0});

  const backup=await (await client.get('/api/settings/backup')).json();
  await data(await other.post('/api/settings/restore',{backup,confirm:true,requestId:randomUUID()}));
  const restored=(await data(await other.get(api))).items.find(item=>item.title==='Gói hai kỳ');
  assert.equal(restored.finalDue,'2024-03-15');
  assert.equal(restored.status,'paid');
});
