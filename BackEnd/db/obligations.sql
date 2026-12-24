ALTER TABLE finance_wallet_movements
  MODIFY COLUMN kind ENUM('transfer','adjustment','payment','obligation') NOT NULL;

CREATE TABLE IF NOT EXISTS finance_obligations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('borrow','lend','installment','recurring') NOT NULL,
  title VARCHAR(100) NOT NULL,
  counterparty VARCHAR(100) NOT NULL DEFAULT '',
  amount DECIMAL(18,0) NOT NULL CHECK (amount>0),
  first_due DATE NULL,
  recorded_on DATE NULL,
  installments SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  recurring_periods INT UNSIGNED NULL,
  last_due DATE NULL,
  opening_wallet_id BIGINT UNSIGNED NULL,
  note VARCHAR(500) NOT NULL DEFAULT '',
  request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  stopped_at DATETIME(6) NULL,
  archived_at DATETIME(6) NULL,
  deleted_at DATETIME(6) NULL,
  UNIQUE KEY uq_fin_obligation_owner (user_id,id),
  UNIQUE KEY uq_fin_obligation_request (user_id,request_key),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (user_id,opening_wallet_id) REFERENCES finance_wallets(user_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE finance_obligations MODIFY COLUMN first_due DATE NULL;
ALTER TABLE finance_obligations
  ADD COLUMN IF NOT EXISTS recorded_on DATE NULL,
  ADD COLUMN IF NOT EXISTS recurring_periods INT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS last_due DATE NULL,
  ADD COLUMN IF NOT EXISTS archived_at DATETIME(6) NULL,
  ADD COLUMN IF NOT EXISTS deleted_at DATETIME(6) NULL;

CREATE TABLE IF NOT EXISTS finance_obligation_payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  obligation_id BIGINT UNSIGNED NOT NULL,
  wallet_id BIGINT UNSIGNED NOT NULL,
  transaction_id BIGINT UNSIGNED NULL,
  period_index INT UNSIGNED NOT NULL,
  paid_on DATE NOT NULL,
  amount DECIMAL(18,0) NOT NULL CHECK (amount>0),
  request_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  UNIQUE KEY uq_fin_due_period (user_id,obligation_id,period_index),
  UNIQUE KEY uq_fin_due_request (user_id,request_key),
  UNIQUE KEY uq_fin_due_transaction (user_id,transaction_id),
  FOREIGN KEY (user_id,obligation_id) REFERENCES finance_obligations(user_id,id),
  FOREIGN KEY (user_id,wallet_id) REFERENCES finance_wallets(user_id,id),
  FOREIGN KEY (transaction_id) REFERENCES finance_transactions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
