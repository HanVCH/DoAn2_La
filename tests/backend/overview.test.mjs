import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, register, account } from '../support/fixture.mjs';

async function data(response, status=200) {
  const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result.data;
}
async function authenticated(t) {
  const f=await setup(t);await data(await register(f.client),201);
  await data(await f.client.post('/api/auth/login',{type:'email',identifier:account.email,password:account.password}));
  await data(await f.client.put('/api/onboarding/profile',{fullName:'Test Period',birthDate:'2000-01-01',hometown:'Hà Nội',monthlyIncome:'0',usagePurpose:'track_expenses'}));
  const challenge=await data(await f.client.post('/api/onboarding/verification/send',{channel:'email'}));
  const otp=f.messages.at(-1).text.match(/Mã xác thực email tài khoản LÁ: (\d{6})/)[1];
  await data(await f.client.post('/api/onboarding/verification/confirm',{challengeId:challenge.challengeId,otp}));
  await data(await f.client.post('/api/onboarding/complete',{}));
  await data(await f.client.post('/api/transactions/options',{resource:'starter'}),201);
  f.options=await data(await f.client.get('/api/transactions/options'));return f;
}

test('overview range filters transactions and calculates historical assets, debt and wallet adjustments',async t=>{
  const f=await authenticated(t),{client}=f;
  const walletId=f.options.wallets[0].id;
  const income=f.options.categories.find(c=>c.kind==='income').id;
  const expense=f.options.categories.find(c=>c.kind==='expense').id;
  async function create(kind,amount,date,wallet=walletId) {
    return data(await client.post('/api/transactions',{kind,amount,date,walletId:wallet,categoryId:kind==='income'?income:expense,note:date}),201);
  }
  const card=await data(await client.post('/api/wallets',{name:'Historical card',kind:'credit',openingAmount:'50',creditLimit:'1000'}),201);
  await create('income','200','2023-12-31');
  await create('income','1000','2024-01-01');
  await create('expense','100','2024-01-31');
  await create('expense','30','2024-01-20',card.id);
  await create('income','500','2024-02-01');
  await create('income','10','2024-02-02',card.id);
  await data(await client.post(`/api/wallets/${walletId}/adjustments`,{actual:'5000',expectedBalance:'1600',reason:'Adjustment after selected range'}));
  const summary=await data(await client.get('/api/finance/summary?from=2024-01-01&to=2024-01-31'));
  assert.deepEqual(summary.totals,{count:'3',income:'1000',expense:'130'});
  assert.deepEqual(summary.walletTotals,{assets:'1100',debt:'80',net:'1020'});
  assert.equal(summary.balance,'1020');assert.equal(summary.cycle.custom,true);
  assert.equal(summary.cycle.from,'2024-01-01');assert.equal(summary.cycle.through,'2024-01-31');
  assert.equal(summary.budgets.month,'2024-01');
  assert.equal(summary.recent.length,3);
  assert.ok(summary.recent.every(row=>row.date>='2024-01-01'&&row.date<='2024-01-31'));
  assert.equal(summary.daily.length,3);
  assert.equal(summary.spending.find(row=>row.id===expense).spent,'130');
  const empty=await data(await client.get('/api/finance/summary?from=2024-01-05&to=2024-01-05'));
  assert.equal(empty.totals.income,'0');assert.equal(empty.totals.expense,'0');
  assert.deepEqual(empty.daily,[]);assert.deepEqual(empty.recent,[]);
  assert.equal(empty.balance,'1150');
});

test('overview range rejects missing, reversed, impossible and excessive dates without changing monthly reports',async t=>{
  const f=await authenticated(t);
  for(const query of ['from=2024-01-01','to=2024-01-31','from=2024-02-30&to=2024-03-01',
    'from=2024-02-01&to=2024-01-01','from=2020-01-01&to=2040-01-01',
    'month=2024-01&from=2024-01-01&to=2024-01-31','from[]=2024-01-01&to=2024-01-31']) {
    const response=await f.client.get('/api/finance/summary?'+query);
    assert.equal(response.status,400);assert.equal((await response.json()).code,'FINANCE_INVALID');
  }
  const report=await data(await f.client.get('/api/reports?month=2024-01'));
  assert.equal(report.cycle.month,'2024-01');assert.equal(report.cycle.custom,undefined);
});
