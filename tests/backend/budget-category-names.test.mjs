import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, createClient, register, account } from '../support/fixture.mjs';

async function data(response,status=200) {
  const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result.data;
}
async function signIn(f,client=f.client,credentials=account) {
  await client.init();await data(await register(client,credentials),201);
  await data(await client.post('/api/auth/login',{type:'email',identifier:credentials.email,password:credentials.password}));
  await data(await client.put('/api/onboarding/profile',{fullName:'Budget Names',birthDate:'2000-01-01',hometown:'Hà Nội',monthlyIncome:'0',usagePurpose:'track_expenses'}));
  const challenge=await data(await client.post('/api/onboarding/verification/send',{channel:'email'}));
  const otp=f.messages.filter(message=>message.to.includes(credentials.email)).at(-1).text.match(/Mã xác thực email tài khoản LÁ: (\d{6})/)[1];
  await data(await client.post('/api/onboarding/verification/confirm',{challengeId:challenge.challengeId,otp}));
  await data(await client.post('/api/onboarding/complete',{}));
}
const body=categoryName=>({categoryName,baseAmount:'1500000',month:'2024-01'});

test('typed budget categories are created, reused by name and scoped to each account',async t=>{
  const f=await setup(t);await signIn(f);
  const first=await data(await f.client.post('/api/budgets',body('  Ăn uống  ')),201);
  const categoryId=first.items[0].categoryId;
  assert.equal(first.items[0].category,'Ăn uống');assert.equal(first.items[0].baseAmount,'1500000');
  const duplicate=await f.client.post('/api/budgets',body('ĂN UỐNG'));
  assert.equal(duplicate.status,409);assert.equal((await duplicate.json()).code,'BUDGET_EXISTS');
  const second=await data(await f.client.post('/api/budgets',{...body('ăn uống'),month:'2024-02'}),201);
  assert.equal(second.items[0].categoryId,categoryId);
  assert.equal((await f.db.execute('SELECT COUNT(*) AS n FROM finance_categories'))[0].n,'1');
  const other=createClient(f.base);await signIn(f,other,{...account,email:'another-budget@example.test',phone:'0908555666'});
  const foreign=await data(await other.post('/api/budgets',body('Ăn uống')),201);
  assert.notEqual(foreign.items[0].categoryId,categoryId);
  assert.equal((await f.db.execute('SELECT COUNT(*) AS n FROM finance_categories'))[0].n,'2');
});

test('invalid budget names create nothing and a failed budget insert rolls its new category back',async t=>{
  const f=await setup(t);await signIn(f);
  for(const categoryName of ['', '   ', 'x'.repeat(81), 'bad\u0000name', ['wrong']]) {
    assert.equal((await f.client.post('/api/budgets',body(categoryName))).status,400);
  }
  assert.equal((await f.client.post('/api/budgets',{...body('Books'),baseAmount:'0'})).status,400);
  assert.equal((await f.db.execute('SELECT COUNT(*) AS n FROM finance_categories'))[0].n,'0');
  await f.ddl("CREATE TRIGGER fail_named_budget BEFORE INSERT ON finance_budgets FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='TEST_BUDGET_ROLLBACK'");
  assert.equal((await f.client.post('/api/budgets',body('Đọc sách'))).status,503);
  assert.equal((await f.db.execute('SELECT COUNT(*) AS n FROM finance_categories'))[0].n,'0');
  assert.equal((await f.db.execute('SELECT COUNT(*) AS n FROM finance_budgets'))[0].n,'0');
});

test('typed categories respect hidden entries and renamed default categories',async t=>{
  const f=await setup(t);await signIn(f);
  await data(await f.client.post('/api/transactions/options',{resource:'starter'}),201);
  const options=await data(await f.client.get('/api/transactions/options'));
  const food=options.categories.find(category=>category.name==='Ăn uống');
  await data(await f.client.put('/api/settings/categories/'+food.id,{name:'Ăn uống gia đình',hidden:false,icon:'noodles'}));
  const created=await data(await f.client.post('/api/budgets',body('Ăn uống')),201);
  assert.notEqual(created.items[0].categoryId,food.id);
  await data(await f.client.put('/api/settings/categories/'+food.id,{name:'Ăn uống gia đình',hidden:true,icon:'noodles'}));
  assert.equal((await f.client.post('/api/budgets',body('Ăn uống gia đình'))).status,400);
  assert.equal((await f.client.post('/api/budgets',{...body('Books'),categoryId:food.id})).status,400);
});
