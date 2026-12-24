const { test,expect } = require('@playwright/test');

test('scans a real receipt image locally, flags a duplicate and waits for the user to save',async({page})=>{
  test.setTimeout(90_000);
  await page.setViewportSize({width:390,height:844});
  await page.goto('/login');
  const fixture = await page.evaluate(async()=>{
    const headers={'Content-Type':'application/json','X-CSRF-Token':document.querySelector('meta[name=csrf-token]').content};
    async function post(url,body){
      const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(body)});
      const {data,message}=await response.json();
      if (!response.ok) throw new Error(message);
      return data;
    }
    await post('/api/auth/login',{type:'email',identifier:'app-shell@gmail.com',password:'LaCu2026'});
    await post('/api/transactions/options',{resource:'starter'});
    const {wallets,categories}=(await (await fetch('/api/transactions/options')).json()).data;
    const wallet=wallets.find(item=>item.kind==='cash');
    const category=categories.find(item=>item.defaultKey==='food');
    await post('/api/transactions',{kind:'expense',amount:'185000',date:'2025-11-21',walletId:wallet.id,categoryId:category.id,note:'Giao dịch đã có'});

    const canvas=document.createElement('canvas');
    canvas.width=1200;
    canvas.height=660;
    const context=canvas.getContext('2d');
    context.fillStyle='#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.fillStyle='#111';
    context.font='bold 44px Arial';
    const lines=['HÓA ĐƠN NHÀ HÀNG','Ngày giao dịch: 21/11/2025','Tổng tạm tính: 170.000 VND','Tổng thanh toán: 185.000 VND','Tiền khách đưa: 200.000 VND','Nội dung: Bữa trưa'];
    lines.forEach((line,index)=>context.fillText(line,60,95+index*88));
    return {png:canvas.toDataURL('image/png').split(',')[1],walletId:wallet.id,categoryId:category.id,
      uniqueCash:wallets.filter(item=>item.kind==='cash').length===1};
  });
  await page.goto('/transactions');
  await expect(page.locator('#tx-count')).toContainText(/giao dịch/);
  const requests=[];
  page.on('request',request=>requests.push({url:request.url(),method:request.method()}));
  await page.getByRole('button',{name:'Thêm giao dịch',exact:true}).click();
  const form=page.locator('#tx-form');
  await form.locator('#tx-scan-input').setInputFiles({
    name:'hoa-don.png',mimeType:'image/png',buffer:Buffer.from(fixture.png,'base64'),
  });
  await expect(form.locator('#tx-scan-status')).toContainText('Đã điền thông tin từ ảnh',{timeout:65_000});
  await expect(form.locator('[name="amount"]')).toHaveValue('185.000');
  await expect(form.locator('[name="date"]')).toHaveValue('21/11/25');
  await expect(form.locator('[name="categoryId"]')).toHaveValue(fixture.categoryId);
  const walletSelect=form.locator('[name="walletId"]');
  await expect(walletSelect).toHaveValue(fixture.uniqueCash ? fixture.walletId : '');
  if (fixture.uniqueCash) {
    await expect(walletSelect).toBeHidden();
    await expect(form.locator('#tx-wallet-auto')).toContainText('Ví ghi nhận:');
  }
  await expect(form.locator('#tx-scan-duplicate')).toContainText('tránh ghi trùng');
  expect(requests.every(entry=>entry.method==='GET')).toBe(true);
  expect(requests.every(entry=>new URL(entry.url).origin===new URL(page.url()).origin)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  if (!fixture.uniqueCash) await walletSelect.selectOption(fixture.walletId);
  const saved=page.waitForResponse(response=>response.request().method()==='POST' && new URL(response.url()).pathname==='/api/transactions');
  await form.getByRole('button',{name:'Lưu giao dịch'}).click();
  expect((await saved).status()).toBe(201);
  await expect(form).toBeHidden();
});
