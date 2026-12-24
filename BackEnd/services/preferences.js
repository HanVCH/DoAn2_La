export const defaultPreferences = {currency:'VND',numberStyle:'dots',cycleStartDay:1};

export async function readPreferences(db,user) {
  const [row] = await db.execute(`SELECT s.number_style AS numberStyle,s.cycle_start_day AS cycleStartDay,s.default_wallet_id AS defaultWalletId,
    s.default_payment_method AS defaultPaymentMethod,w.name AS defaultWalletName FROM user_finance_settings s
    LEFT JOIN finance_wallets w ON w.user_id=s.user_id AND w.id=s.default_wallet_id WHERE s.user_id=?`,[user]);
  if(!row)return {...defaultPreferences};
  const {defaultWalletId,defaultPaymentMethod,defaultWalletName,...display}=row;
  return {...defaultPreferences,...display,...(defaultWalletId?{defaultWalletId,defaultWalletName}:{}),...(defaultPaymentMethod?{defaultPaymentMethod}:{})};
}
