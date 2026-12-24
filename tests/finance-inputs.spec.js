const {test,expect}=require('@playwright/test');

async function login(page) {
  await page.goto('/login');
  const status=await page.evaluate(async()=>{
    const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':document.querySelector('meta[name=csrf-token]').content},body:JSON.stringify({type:'email',identifier:'app-shell@gmail.com',password:'LaCu2026'})});return response.status;
  });expect(status).toBe(200);
}
const currentYear=page=>page.evaluate(()=>Number(new Intl.DateTimeFormat('en-CA',{year:'numeric',timeZone:'Asia/Ho_Chi_Minh'}).format(new Date())));

async function checkMoney(input,page) {
  await input.fill('');await input.focus();
  for(const [digit,expected] of [['1','1'],['5','15'],['0','150'],['0','1.500'],['0','15.000'],['0','150.000'],['0','1.500.000']]) {
    await page.keyboard.type(digit);
    await expect(input).toHaveValue(expected);
    expect(await input.evaluate(el=>el.selectionStart)).toBe(expected.length);
  }
  await expect(input).toHaveValue('1.500.000');
  await input.evaluate(el=>el.setSelectionRange(2,2));await page.keyboard.press('Backspace');
  await expect(input).toHaveValue('500.000');
  await page.keyboard.type('2');await expect(input).toHaveValue('2.500.000');
  await input.fill('1500000');await input.evaluate(el=>el.setSelectionRange(1,1));await page.keyboard.press('Delete');
  await expect(input).toHaveValue('100.000');
  await input.evaluate(el=>{el.value='1234567';el.setSelectionRange(1,4);el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));});
  expect(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd).replaceAll('.',''))).toBe('234');
  await input.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent('compositionstart'));el.value='12345';el.setSelectionRange(5,5);
    el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,inputType:'insertCompositionText'}));
  });
  await expect(input).toHaveValue('12345');
  await input.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend')));await expect(input).toHaveValue('12.345');
}

test('budget limit and goal amount keep digits and caret stable while typing, deleting, selecting and composing',async({page})=>{
  await login(page);await page.goto('/budgets');
  await page.getByRole('button',{name:'Tạo ngân sách',exact:true}).click();
  const budget=page.locator('#budget-dialog');const limit=budget.getByLabel('Hạn mức (VND)',{exact:true});
  await checkMoney(limit,page);
  await limit.fill('');await limit.pressSequentially('1500000');
  await budget.getByLabel('Danh mục chi',{exact:true}).fill('Hạn mức gõ liên tiếp');
  const budgetRequest=page.waitForRequest(request=>request.method()==='POST'&&request.url().endsWith('/api/budgets'));
  await budget.getByRole('button',{name:'Lưu ngân sách',exact:true}).click();
  expect((await budgetRequest).postDataJSON().baseAmount).toBe('1500000');await expect(budget).toBeHidden();
  await page.goto('/goals');await page.getByRole('button',{name:'Tạo hũ chi tiêu',exact:true}).click();
  const goal=page.locator('#goal-dialog');const amount=goal.getByLabel('Số tiền mục tiêu (VND)',{exact:true});
  await checkMoney(amount,page);
  await amount.fill('');await amount.pressSequentially('5000000');
  await goal.getByLabel('Tên hũ',{exact:true}).fill('Mục tiêu gõ liên tiếp');
  const goalRequest=page.waitForRequest(request=>request.method()==='POST'&&request.url().endsWith('/api/goals'));
  await goal.getByRole('button',{name:'Lưu hũ chi tiêu',exact:true}).click();
  expect((await goalRequest).postDataJSON().targetAmount).toBe('5000000');await expect(goal).toBeHidden();
});

test('year fields accept typed years including years beyond five years ahead',async({page})=>{
  await login(page);const current=await currentYear(page);
  const future=String(current+20);
  await page.goto('/reports');
  await page.locator('#report-year').fill(future);await page.locator('#report-year').press('Tab');
  await expect(page.locator('#report-range')).toContainText(future.slice(-2));
  await page.goto('/budgets');
  await page.locator('#budget-year').fill(future);await page.locator('#budget-year').press('Tab');
  await expect(page.locator('#budget-year')).toHaveValue(future);
  await page.getByRole('button',{name:'Tạo ngân sách',exact:true}).click();
  await page.locator('#budget-dialog').getByRole('button',{name:'Chọn tháng và năm',exact:true}).click();
  const picker=page.locator('#budget-dialog .finance-date-picker');
  await picker.getByRole('spinbutton',{name:'Năm',exact:true}).fill(future);
  await picker.getByRole('combobox',{name:'Tháng',exact:true}).selectOption('01');
  await picker.getByRole('button',{name:'Áp dụng',exact:true}).click();
  await expect(page.locator('#budget-form [name=month]')).toHaveValue('01/'+future.slice(-2));
  await page.goto('/goals');await page.getByRole('button',{name:'Tạo hũ chi tiêu',exact:true}).click();
  const dialog=page.locator('#goal-dialog');let leap=current+8;while(leap%4||(!(leap%100)&&leap%400))leap++;
  await dialog.getByLabel('Tên hũ',{exact:true}).fill('Năm nhập tự do');
  await dialog.getByLabel('Số tiền mục tiêu (VND)',{exact:true}).fill('1000000');
  await page.locator('#goal-year').fill(String(leap));await page.locator('#goal-month').selectOption('02');await page.locator('#goal-day').selectOption('29');
  await page.locator('#goal-year').fill('');await page.locator('#goal-year').pressSequentially(String(leap+4));
  await expect(page.locator('#goal-day')).toHaveValue('29');
  await expect(page.locator('#goal-date-hint')).toContainText(`29/02/${String(leap+4).slice(-2)}`);
  const request=page.waitForRequest(request=>request.method()==='POST'&&request.url().endsWith('/api/goals'));
  await dialog.getByRole('button',{name:'Lưu hũ chi tiêu',exact:true}).click();
  expect((await request).postDataJSON().dueDate).toBe(`${leap+4}-02-29`);await expect(dialog).toBeHidden();
  await page.goto('/settings#settings-profile');
  const birth=page.locator('#birthDate').locator('..');
  await birth.getByRole('button',{name:'Chọn ngày, tháng và năm',exact:true}).click();
  await birth.getByRole('spinbutton',{name:'Năm',exact:true}).fill('1995');
  await birth.getByRole('button',{name:'Áp dụng',exact:true}).click();await expect(page.locator('#birthDate')).toHaveValue(/95$/);
  await page.goto('/dashboard');
  await expect(page.locator('#overview-from')).toHaveAttribute('max','9999-12-31');
});

test('existing deadline years round-trip through editable year fields',async({page})=>{
  await login(page);const current=await currentYear(page);
  const savedYear=String(current+8),dueDate=`${savedYear}-05-01`;
  const created=await page.evaluate(async dueDate=>{
    const response=await fetch('/api/goals',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':document.querySelector('meta[name=csrf-token]').content},body:JSON.stringify({name:'Hạn cũ cần giữ',targetAmount:'1000000',dueDate})});return response.status;
  },dueDate);expect(created).toBe(201);
  await page.goto('/goals');
  await page.locator('#goals-items > li').filter({hasText:'Hạn cũ cần giữ'}).getByRole('button',{name:'Sửa hũ',exact:true}).click();
  await expect(page.locator('#goal-year')).toHaveValue(savedYear);
  const request=page.waitForRequest(request=>request.method()==='PUT'&&request.url().includes('/api/goals/'));
  await page.locator('#goal-dialog').getByRole('button',{name:'Lưu hũ chi tiêu',exact:true}).click();
  expect((await request).postDataJSON().dueDate).toBe(dueDate);await expect(page.locator('#goal-dialog')).toBeHidden();
  await page.getByRole('button',{name:'Tạo hũ chi tiêu',exact:true}).click();
  await expect(page.locator('#goal-year')).toHaveValue('');
  await page.locator('#goal-year').fill(String(current+40));await expect(page.locator('#goal-year')).toHaveValue(String(current+40));
});

test('goal date choices exclude past dates and a deadline of today can be saved',async({page})=>{
  await login(page);
  await page.goto('/goals');
  const {today,yesterday}=await page.evaluate(async()=>{
    const {localFinanceDate}=await import('/js/transaction-policy.mjs');
    const now=Date.now();
    return {today:localFinanceDate(new Date(now)),yesterday:localFinanceDate(new Date(now-86_400_000))};
  });
  const [todayYear,todayMonth,todayDay]=today.split('-');
  const [oldYear,oldMonth,oldDay]=yesterday.split('-');
  await page.getByRole('button',{name:'Tạo hũ chi tiêu',exact:true}).click();
  const dialog=page.locator('#goal-dialog');
  const year=dialog.locator('#goal-year'),month=dialog.locator('#goal-month'),day=dialog.locator('#goal-day');
  await expect(year).toHaveAttribute('min',todayYear);
  await year.fill(todayYear);
  await month.selectOption(todayMonth);
  if (Number(todayMonth)>1) await expect(month.locator('option[value="01"]')).toBeDisabled();
  if (Number(todayDay)>1) await expect(day.locator('option[value="01"]')).toBeDisabled();
  await year.fill('');
  await month.selectOption(oldMonth);
  await day.selectOption(oldDay);
  await year.fill(oldYear);
  await expect(dialog.locator('#goal-date-hint')).toContainText('từ hôm nay trở đi');
  await dialog.getByLabel('Tên hũ',{exact:true}).fill('Mục tiêu hạn hôm nay');
  await dialog.getByLabel('Số tiền mục tiêu (VND)',{exact:true}).fill('1000000');
  const save=dialog.getByRole('button',{name:'Lưu hũ chi tiêu',exact:true});
  await save.click();
  await expect(dialog).toBeVisible();
  await year.fill(todayYear);
  await month.selectOption(todayMonth);
  await day.selectOption(todayDay);
  const response=page.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/api/goals'));
  await save.click();
  const saved=await response;
  expect(saved.status()).toBe(201);
  expect((await saved.json()).data.dueDate).toBe(today);
  await expect(dialog).toBeHidden();
});

test('new wallets offer only cash and account money and legacy debt retains its accounting when edited',async({page})=>{
  await login(page);await page.goto('/wallets');
  await page.getByRole('button',{name:'Thêm ví',exact:true}).click();
  const editor=page.locator('#wallet-editor'),kind=editor.getByLabel('Loại ví');
  await expect(editor.getByLabel('Đơn vị tiền tệ')).toHaveCount(0);
  await expect(kind.locator('option')).toHaveText(['Tiền mặt','Ví tài khoản']);
  await kind.selectOption('bank');await editor.getByLabel('Tên ví').fill('Tiền tài khoản kiểm thử');
  await editor.getByLabel('Tên ngân hàng (tùy chọn)').fill('Ngân hàng thử nghiệm');
  const openingAmount=editor.getByLabel('Số dư ban đầu (VND)');
  await expect(openingAmount).toHaveValue('0');
  await openingAmount.press('End');
  await openingAmount.pressSequentially('123');
  await expect(openingAmount).toHaveValue('123');
  await openingAmount.pressSequentially('4');
  await expect(openingAmount).toHaveValue('1.234');
  await openingAmount.pressSequentially('56');
  await expect(openingAmount).toHaveValue('123.456');
  await editor.getByRole('button',{name:'Lưu ví',exact:true}).click();await expect(editor).toBeHidden();
  const bankCard=page.locator('#wallet-items > li').filter({hasText:'Tiền tài khoản kiểm thử'});
  await expect(bankCard).toBeVisible();
  await expect(bankCard).not.toContainText(/Ngân hàng thử nghiệm|Đang hoạt động|VND ·/);
  await bankCard.getByRole('button',{name:'Sửa ví',exact:true}).click();
  await expect(editor.getByLabel('Tên ngân hàng (tùy chọn)')).toHaveValue('Ngân hàng thử nghiệm');
  await editor.getByRole('button',{name:'Hủy',exact:true}).click();
  const status=await page.evaluate(async()=>{
    const response=await fetch('/api/wallets',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':document.querySelector('meta[name=csrf-token]').content},body:JSON.stringify({name:'Ví nợ cũ',kind:'credit',openingAmount:'100000',creditLimit:'1000000'})});return response.status;
  });expect(status).toBe(201);await page.reload();
  await page.locator('#wallet-items > li').filter({hasText:'Ví nợ cũ'}).getByRole('button',{name:'Sửa ví',exact:true}).click();
  await expect(kind).toBeDisabled();await expect(kind).toHaveValue('bank');
  await editor.getByLabel('Tên ví').fill('Ví nợ cũ đã sửa');
  const request=page.waitForRequest(request=>request.method()==='PUT'&&/\/api\/wallets\/\d+$/.test(request.url()));
  await editor.getByRole('button',{name:'Lưu ví',exact:true}).click();expect((await request).postDataJSON().kind).toBe('credit');
  await expect(editor).toBeHidden();
  const wallets=(await (await page.request.get('/api/wallets')).json()).data.items;
  expect(wallets.find(wallet=>wallet.name==='Ví nợ cũ đã sửa').balance).toBe('100000');
});
