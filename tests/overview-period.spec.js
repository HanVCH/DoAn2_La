const {test,expect}=require('@playwright/test');

test('overview date selector filters real data, persists the range and resets on mobile',async({page})=>{
  await page.goto('/login');
  const created=await page.evaluate(async()=>{
    const headers={'Content-Type':'application/json','X-CSRF-Token':document.querySelector('meta[name=csrf-token]').content};
    async function post(url,body){const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw new Error(result.message);return result.data;}
    await post('/api/auth/login',{type:'email',identifier:'app-shell@gmail.com',password:'LaCu2026'});
    await post('/api/transactions/options',{resource:'starter'});
    const wallet=await post('/api/wallets',{name:'Overview period test',kind:'cash',openingAmount:'0'});
    const options=(await (await fetch('/api/transactions/options')).json()).data;
    for(const [kind,amount,date,note] of [['income','1111','2022-01-05','Thu trong khoảng'],['expense','222','2022-01-07','Chi trong khoảng'],['income','333','2022-02-01','Ngoài khoảng']]){
      await post('/api/transactions',{kind,amount,date,note,walletId:wallet.id,categoryId:options.categories.find(c=>c.kind===kind).id});
    }
    return true;
  });expect(created).toBe(true);
  await page.goto('/dashboard');
  await expect(page.locator('#finance-stats h2').first()).toHaveText('Tổng số dư');
  await expect(page.locator('.quick-links')).toHaveCount(0);
  await page.getByRole('button',{name:'Chọn khoảng thời gian',exact:true}).click();
  const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
  await dialog.getByLabel('Từ ngày',{exact:true}).fill('01/01/22');
  await dialog.getByLabel('Đến ngày',{exact:true}).fill('31/01/22');
  const apply=dialog.locator('.finance-dialog-actions').getByRole('button',{name:'Áp dụng',exact:true});
  await apply.click();
  await expect(page.locator('#overview-period')).toHaveText('01/01/22 – 31/01/22');
  await expect(page.locator('#finance-stats .stat-value').nth(1)).toContainText('1.111');
  await expect(page.locator('#finance-stats .stat-value').nth(2)).toContainText('222');
  const netFlow = page.locator('#finance-stats .stat-card').filter({has:page.getByRole('heading',{name:'Thu trừ chi',exact:true})});
  await expect(netFlow.locator('.stat-value')).toContainText('+889');
  await expect(netFlow.locator('.stat-note')).toHaveText('Có dư trong kỳ');
  await expect(page.locator('#finance-recent')).toContainText('Thu trong khoảng');
  await expect(page.locator('#finance-recent')).not.toContainText('Ngoài khoảng');
  await expect(page.locator('#cashflow-chart')).toBeVisible();
  await page.reload();await expect(page.locator('#overview-period')).toHaveText('01/01/22 – 31/01/22');
  await page.setViewportSize({width:320,height:700});
  await page.getByRole('button',{name:'Chọn khoảng thời gian',exact:true}).click();
  await expect(dialog.getByLabel('Từ ngày',{exact:true})).toHaveValue('01/01/22');
  await expect(dialog.getByLabel('Đến ngày',{exact:true})).toHaveValue('31/01/22');
  await dialog.getByLabel('Từ ngày',{exact:true}).fill('01/02/22');
  await dialog.getByLabel('Đến ngày',{exact:true}).fill('01/01/22');
  await apply.click();
  await expect(page.locator('#overview-period-error')).toContainText('Từ ngày không được sau');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'artifacts/screenshots/overview-period-mobile.png',fullPage:true});
  await dialog.getByRole('button',{name:'Về kỳ hiện tại',exact:true}).click();
  await expect(dialog).not.toBeVisible();await expect(page).not.toHaveURL(/from=/);
  await page.getByRole('button',{name:'Chọn khoảng thời gian',exact:true}).click();
  await dialog.getByRole('combobox',{name:'Khoảng thời gian',exact:true}).selectOption('7');
  const from=await dialog.getByLabel('Từ ngày',{exact:true}).getAttribute('data-iso'),to=await dialog.getByLabel('Đến ngày',{exact:true}).getAttribute('data-iso');
  expect((Date.parse(to)-Date.parse(from))/86400000).toBe(6);
  await apply.click();
  await expect(page).toHaveURL(/from=.*to=/);
});
