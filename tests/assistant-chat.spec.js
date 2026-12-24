const {test,expect}=require('@playwright/test');

test('leaf assistant opens, reads finance data, and links to the requested month',async({page})=>{
  await page.goto('/login');
  await page.evaluate(async()=>{
    const headers={'Content-Type':'application/json','X-CSRF-Token':document.querySelector('meta[name=csrf-token]').content};
    async function post(path,body) {
      const response=await fetch(path,{method:'POST',headers,body:JSON.stringify(body)});
      const {message,data}=await response.json();
      if(!response.ok) throw new Error(message);
      return data;
    }
    await post('/api/auth/login',{type:'email',identifier:'app-shell@gmail.com',password:'LaCu2026'});
    await post('/api/transactions/options',{resource:'starter'});
    const {wallets,categories}=(await (await fetch('/api/transactions/options')).json()).data;
    const walletId=wallets[0].id;
    const food=categories.find(category=>category.defaultKey==='food');
    const salary=categories.find(category=>category.defaultKey==='salary');
    await post('/api/transactions',{walletId,categoryId:salary.id,kind:'income',amount:'1200000',date:'2025-11-05'});
    await post('/api/transactions',{walletId,categoryId:food.id,kind:'expense',amount:'350000',date:'2025-11-06',note:'Đi chợ'});
    await post('/api/budgets',{categoryId:food.id,month:'2025-11',baseAmount:'400000',threshold:80});
    await post('/api/goals',{name:'Quỹ học tập',targetAmount:'1000000'});
  });
  await page.setViewportSize({width:390,height:844});
  const writes=[];
  page.on('request',request=>{
    if (['POST','PUT','DELETE'].includes(request.method())) writes.push(new URL(request.url()).pathname);
  });
  await page.goto('/dashboard');
  const launcher=page.locator('.assistant-launcher');
  const panel=page.getByRole('dialog',{name:'Trợ lý LÁ'});
  await expect(launcher).toHaveAttribute('aria-expanded','false');
  await launcher.click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading')).toBeFocused();
  const input=panel.getByRole('textbox',{name:'Nhập câu hỏi'});

  await input.fill('Thu chi tháng 11/2025');
  await input.press('Enter');
  await expect(panel.locator('.assistant-net')).toHaveText(/\+850\.000/);
  await expect(panel.locator('.assistant-period')).toHaveText('01/11/25 – 30/11/25');
  const reports=panel.getByRole('link',{name:'Xem báo cáo →'});
  await expect(reports).toHaveAttribute('href','/reports?month=2025-11');
  await input.fill('Ngân sách sắp vượt tháng 11/2025');
  await input.press('Enter');
  await expect(panel.getByText('Còn lại 50.000 ₫')).toBeVisible();
  await panel.getByRole('button',{name:'Tiến độ tiết kiệm',exact:true}).click();
  await expect(panel.getByText('Quỹ học tập')).toBeVisible();
  const shortcuts=panel.getByRole('group',{name:'Xem nhanh'});
  await shortcuts.getByRole('button',{name:'Giao dịch gần đây'}).click();
  await expect(panel.getByText(/^Đi chợ/)).toBeVisible();
  await expect(panel.getByText('06/11/25 · Chi · Ăn uống')).toBeVisible();
  await expect(panel.getByRole('link',{name:'Xem giao dịch →'})).toHaveAttribute('href','/transactions');
  await shortcuts.getByRole('button',{name:'Số dư các ví'}).click();
  const balances=panel.locator('.assistant-result').filter({hasText:'Tổng số dư'});
  await expect(balances.locator('.assistant-net')).toHaveText(/850\.000/);
  await expect(balances.getByText('Tiền mặt',{exact:true})).toBeVisible();
  await expect(balances.getByRole('link',{name:'Mở Ví của tôi →'})).toHaveAttribute('href','/wallets');
  await input.fill('Hôm nay tôi mua bánh hết 15k');
  await input.press('Enter');
  await expect(panel.getByText('Bạn có thể xem nhanh thu chi',{exact:false})).toBeVisible();
  await expect(panel.getByRole('button',{name:'Lưu khoản chi'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  await panel.getByRole('button',{name:'Thu gọn Trợ lý LÁ'}).click();
  await expect(launcher).toHaveAttribute('aria-expanded','false');
  await expect(launcher).toBeFocused();
  await launcher.click();
  await expect(panel.locator('.assistant-net').first()).toHaveText(/\+850\.000/);
  await reports.click();
  await expect(page.locator('#report-range')).toHaveText('01/11/25 – 30/11/25');
  expect(writes).toEqual(Array(6).fill('/api/support/assistant'));
});
