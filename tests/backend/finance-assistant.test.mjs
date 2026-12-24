import { test } from 'node:test';
import assert from 'node:assert/strict';
import { account,createClient,register,startFixture } from '../support/fixture.mjs';

const endpoint='/api/support/assistant';
async function data(response,status=200) {
  const body=await response.json();
  assert.equal(response.status,status,JSON.stringify(body));
  return body.data;
}

async function completeAccount(fixture,client,credentials) {
  await data(await client.put('/api/onboarding/profile',{
    fullName:'Nguyễn Văn An',birthDate:'2000-02-29',hometown:'Đà Nẵng',monthlyIncome:'0',
    usagePurpose:'track_expenses',usagePurposeNote:'',
  }));
  const challenge=await data(await client.post('/api/onboarding/verification/send',{channel:'email'}));
  const message=fixture.messages.findLast(mail=>mail.to.includes(credentials.email));
  const otp=message.text.match(/Mã xác thực email tài khoản LÁ: (\d{6})/)[1];
  await data(await client.post('/api/onboarding/verification/confirm',{challengeId:challenge.challengeId,otp}));
  await data(await client.post('/api/onboarding/complete',{}));
}

test('finance assistant uses the authenticated account and works without an AI provider',async t=>{
  const f=await startFixture({supportFetch:()=>{assert.fail('Assistant should not contact the configured provider');}});
  t.after(()=>f.close());
  const first=createClient(f.base);
  await first.init();
  await data(await first.post(endpoint,{message:'Thu chi tháng này'}),401);
  await data(await register(first),201);
  await data(await first.post('/api/auth/login',{type:'email',identifier:account.email,password:account.password}));
  await data(await first.post(endpoint,{message:'Thu chi tháng này'}),403);
  await completeAccount(f,first,account);

  const second=createClient(f.base);
  const other={...account,email:'assistant-owner@example.test',phone:'0905712666'};
  await second.init();
  await data(await register(second,other),201);
  await data(await second.post('/api/auth/login',{type:'email',identifier:other.email,password:other.password}));
  await completeAccount(f,second,other);
  await data(await second.post('/api/transactions/options',{resource:'starter'}),201);
  const {wallets,categories}=await data(await second.get('/api/transactions/options'));
  const transaction=await data(await second.post('/api/transactions',{
    kind:'income',amount:'4210000',walletId:wallets[0].id,
    categoryId:categories.find(item=>item.defaultKey==='salary').id,date:'2025-11-07',
  }),201);
  assert.equal(transaction.amount,'4210000');
  const [owner]=await f.db.execute('SELECT id FROM users WHERE email=?',[other.email]);

  const own=await data(await second.post(endpoint,{message:'Tháng 11/2025 tôi có dư không?'}));
  assert.equal(own.card.net,'4210000');
  assert.equal(own.action.href,'/reports?month=2025-11');
  const queried=await data(await first.post(endpoint,{message:'Thu chi tháng 11/2025',userId:owner.id}));
  assert.equal(queried.card.income,'0');
  assert.equal(queried.card.net,'0');
  await data(await first.post(endpoint,{message:'Tiến độ tiết kiệm'},{'X-CSRF-Token':''}),403);
  const help=await data(await first.post(endpoint,{message:'Cách quét hóa đơn?'}));
  assert.equal(help.action.href,'/transactions');

  const recent=await data(await second.post(endpoint,{message:'Giao dịch gần đây'}));
  assert.deepEqual(recent.card.items,[{kind:'income',amount:'4210000',date:'2025-11-07',note:'',category:'Lương'}]);
  const balances=await data(await second.post(endpoint,{message:'Số dư các ví'}));
  assert.deepEqual(balances.card,{type:'wallets',net:'4210000',items:[{name:'Tiền mặt',kind:'cash',balance:'4210000'}]});
  for (const message of ['Giao dịch gần đây','Số dư các ví']) {
    const result=await data(await first.post(endpoint,{message,userId:owner.id}));
    assert.deepEqual(result.card.items,[]);
  }
  const removed=await data(await second.post(endpoint,{message:'Hôm nay tôi mua bánh hết 15k'}));
  assert.equal(removed.draft,undefined);
  const after=await data(await second.get('/api/transactions'));
  assert.equal(after.total,1);
});
