-- Additive bank-account upgrade. Existing financial rows and balances are retained.
ALTER TABLE finance_wallets
  ADD COLUMN IF NOT EXISTS bank_name VARCHAR(100) NULL,
  ADD COLUMN IF NOT EXISTS currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'VND',
  ADD COLUMN IF NOT EXISTS created_at DATETIME(6) NULL;

ALTER TABLE finance_transactions
  ADD COLUMN IF NOT EXISTS payment_method VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN IF NOT EXISTS request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD UNIQUE KEY IF NOT EXISTS uq_fin_tx_request (user_id,request_key);

ALTER TABLE user_finance_settings
  ADD COLUMN IF NOT EXISTS default_wallet_id BIGINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS default_payment_method VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL;

ALTER TABLE finance_goals ADD UNIQUE KEY IF NOT EXISTS uq_fin_goal_owner (user_id,id);

CREATE TABLE IF NOT EXISTS finance_goal_contributions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  goal_id BIGINT UNSIGNED NOT NULL,
  wallet_id BIGINT UNSIGNED NOT NULL,
  direction ENUM('deposit','withdraw') NOT NULL,
  amount DECIMAL(18,0) NOT NULL CHECK (amount>0),
  request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  entry_date DATE NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_goal_contribution_request (user_id,request_key),
  KEY idx_goal_contribution_wallet (user_id,wallet_id,goal_id),
  FOREIGN KEY (user_id,goal_id) REFERENCES finance_goals(user_id,id),
  FOREIGN KEY (user_id,wallet_id) REFERENCES finance_wallets(user_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS finance_imports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_fin_import_request (user_id,request_key),
  UNIQUE KEY uq_fin_import_hash (user_id,payload_hash),
  FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
