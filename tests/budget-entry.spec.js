const {test,expect}=require('@playwright/test');

test('wallets open inline and a typed new budget category can be saved without leaving the page',async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.goto('/login');
  const loggedIn=await page.evaluate(async()=>{
    const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':document.querySelector('meta[name=csrf-token]').content},body:JSON.stringify({type:'email',identifier:'app-shell@gmail.com',password:'LaCu2026'})});return response.status;
  });expect(loggedIn).toBe(200);
  await page.goto('/transactions');
  const wallets=(await (await page.request.get('/api/wallets')).json()).data.items;
  await page.getByRole('button',{name:'Xem danh sách ví hiện có',exact:true}).click();
  const list=page.getByRole('dialog',{name:'Danh sách ví hiện có',exact:true});
  await expect(list).toBeVisible();await expect(page).toHaveURL(/\/transactions$/);
  await expect(list.locator('li')).toHaveCount(wallets.length);
  if(wallets.length)await expect(list).toContainText(wallets[0].name);
  else await expect(list).toContainText('Bạn chưa có ví nào.');
  await list.getByRole('button',{name:'Đóng',exact:true}).click();await expect(list).toBeHidden();
  await page.goto('/budgets');
  await page.getByRole('button',{name:'Tạo ngân sách',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Tạo ngân sách',exact:true});
  await dialog.getByLabel('Danh mục chi',{exact:true}).fill('Chi phí đọc sách');
  await dialog.getByLabel('Hạn mức (VND)',{exact:true}).fill('1500000');
  await page.screenshot({path:'artifacts/screenshots/budget-typed-category-mobile.png',fullPage:true});
  await dialog.getByRole('button',{name:'Lưu ngân sách',exact:true}).click();
  await expect(dialog).toBeHidden();await expect(page.locator('#budget-items')).toContainText('Chi phí đọc sách');
  await expect(page.locator('#budget-items')).not.toContainText('Hạn mức gốc');
  await page.reload();await expect(page.locator('#budget-items')).toContainText('Chi phí đọc sách');
  const options=(await (await page.request.get('/api/transactions/options')).json()).data;
  expect(options.categories.filter(category=>category.name==='Chi phí đọc sách'&&category.kind==='expense')).toHaveLength(1);
  await page.getByRole('button',{name:'Tạo ngân sách',exact:true}).click();
  await dialog.getByLabel('Danh mục chi',{exact:true}).fill('Chi phí đọc sách');
  await dialog.getByLabel('Hạn mức (VND)',{exact:true}).fill('1500000');
  await dialog.getByRole('button',{name:'Lưu ngân sách',exact:true}).click();
  await expect(dialog.getByRole('alert')).toContainText('đã có ngân sách');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
