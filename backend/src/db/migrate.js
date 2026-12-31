require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const bcrypt = require('bcryptjs');
const db = require('./index');

async function migrate() {
  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    // Admins table
    await client.query(`
      CREATE TABLE IF NOT EXISTS admins (
        id SERIAL PRIMARY KEY,
        username VARCHAR(100) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        full_name VARCHAR(200),
        role VARCHAR(20) NOT NULL DEFAULT 'admin',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await client.query(`
      ALTER TABLE admins ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'admin';
    `);

    await client.query(`
      UPDATE admins SET role = 'admin'
      WHERE role IS NULL OR role = '';
    `);

    const adminPasswordHash = await bcrypt.hash('admin123', 10);

    await client.query(`
      INSERT INTO admins (username, password_hash, full_name, role)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (username) DO NOTHING;
    `, ['superadmin', adminPasswordHash, 'Super Admin', 'superadmin']);

    await client.query(`
      INSERT INTO admins (username, password_hash, full_name, role)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (username) DO NOTHING;
    `, ['admin', adminPasswordHash, 'Administrator', 'admin']);

    // Members table
    await client.query(`
      CREATE TABLE IF NOT EXISTS members (
        id SERIAL PRIMARY KEY,
        ledger_no VARCHAR(50) UNIQUE NOT NULL,
        staff_no VARCHAR(50),
        gifmis_no VARCHAR(50),
        full_name VARCHAR(200) NOT NULL,
        gender VARCHAR(10),
        marital_status VARCHAR(20),
        phone VARCHAR(20),
        email VARCHAR(200),
        date_of_admission DATE,
        bank VARCHAR(100),
        account_number VARCHAR(30),
        department VARCHAR(200),
        next_of_kin VARCHAR(200),
        next_of_kin_relation VARCHAR(100),
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Members indexes
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_full_name_text ON members USING gin(to_tsvector('english', full_name))`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_ledger_no_text ON members USING gin(to_tsvector('english', ledger_no))`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_staff_no_text ON members USING gin(to_tsvector('english', staff_no))`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_department_text ON members USING gin(to_tsvector('english', department))`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_active_created ON members(is_active, created_at)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_composite ON members(is_active, ledger_no)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_count ON members(is_active) WHERE is_active = TRUE`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_is_active ON members(is_active)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_ledger_no ON members(ledger_no)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_members_staff_no ON members(staff_no)`);

    // Auto-deactivation (when a loan's duration expires on upload) records why a
    // member was deactivated, and the reactivation screen reads it back.
    await client.query(`ALTER TABLE members ADD COLUMN IF NOT EXISTS deactivation_reason VARCHAR(50)`);

    // Member portal accounts (one per member, created automatically)
    await client.query(`
      CREATE TABLE IF NOT EXISTS member_accounts (
        id SERIAL PRIMARY KEY,
        member_id INTEGER NOT NULL UNIQUE REFERENCES members(id) ON DELETE CASCADE,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_member_accounts_member ON member_accounts(member_id)`);

    // Give every existing member a default portal login
    const memberPasswordHash = await bcrypt.hash(process.env.MEMBER_DEFAULT_PASSWORD || 'member123', 10);
    await client.query(`
      INSERT INTO member_accounts (member_id, password_hash)
      SELECT m.id, $1 FROM members m
      WHERE NOT EXISTS (SELECT 1 FROM member_accounts a WHERE a.member_id = m.id);
    `, [memberPasswordHash]);

    // Loans table
    await client.query(`
      CREATE TABLE IF NOT EXISTS loans (
        id SERIAL PRIMARY KEY,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        principal NUMERIC(15,2) NOT NULL,
        months INTEGER NOT NULL,
        remaining_balance NUMERIC(15,2) NOT NULL,
        monthly_principal NUMERIC(15,2) NOT NULL,
        total_interest NUMERIC(15,2) NOT NULL,
        monthly_interest NUMERIC(15,2) NOT NULL,
        interest_paid NUMERIC(15,2) DEFAULT 0,
        months_paid INTEGER DEFAULT 0,
        status VARCHAR(20) DEFAULT 'active',
        date_issued DATE DEFAULT CURRENT_DATE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Add interest_rate column to loans if not already present (for existing databases)
    await client.query(`
      ALTER TABLE loans ADD COLUMN IF NOT EXISTS interest_rate NUMERIC(5,4) DEFAULT 0.05;
    `);

    // Add months_remaining column to loans (for diminishing balance calculation)
    await client.query(`
      ALTER TABLE loans ADD COLUMN IF NOT EXISTS months_remaining INTEGER;
    `);

    // Populate months_remaining for existing loans (= months - months_paid)
    await client.query(`
      UPDATE loans SET months_remaining = GREATEST(0, months - months_paid)
      WHERE months_remaining IS NULL;
    `);

    // Loans indexes
    await client.query(`CREATE INDEX IF NOT EXISTS idx_loans_member_status ON loans(member_id, status)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_loans_active_balance ON loans(status, remaining_balance) WHERE status = 'active'`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_loans_member_interest ON loans(member_id, total_interest, interest_paid)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_loans_member_id ON loans(member_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_loans_status ON loans(status)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_loans_months_remaining ON loans(months_remaining)`);

    // Savings table
    await client.query(`
      CREATE TABLE IF NOT EXISTS savings (
        id SERIAL PRIMARY KEY,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        month INTEGER NOT NULL,
        year INTEGER NOT NULL,
        description TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        is_bank BOOLEAN DEFAULT FALSE,
        UNIQUE(member_id, month, year, is_bank)
      );
    `);

    // Bring older databases in line: salary and bank savings are separate rows,
    // so the unique key must include is_bank. Without this, every upload that
    // upserts savings fails on the conflict target.
    await client.query(`ALTER TABLE savings ADD COLUMN IF NOT EXISTS is_bank BOOLEAN DEFAULT FALSE`);
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'savings_member_id_month_year_key') THEN
          ALTER TABLE savings DROP CONSTRAINT savings_member_id_month_year_key;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'savings_member_id_month_year_is_bank_key') THEN
          ALTER TABLE savings ADD CONSTRAINT savings_member_id_month_year_is_bank_key
            UNIQUE (member_id, month, year, is_bank);
        END IF;
      END $$;
    `);

    // Savings indexes
    await client.query(`CREATE INDEX IF NOT EXISTS idx_savings_member_amount ON savings(member_id, amount)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_savings_member_month_year ON savings(member_id, month, year)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_savings_member_id ON savings(member_id)`);

    // Shares table
    await client.query(`
      CREATE TABLE IF NOT EXISTS shares (
        id SERIAL PRIMARY KEY,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        month INTEGER NOT NULL,
        year INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(member_id, month, year)
      );
    `);

    // Shares indexes
    await client.query(`CREATE INDEX IF NOT EXISTS idx_shares_member_id ON shares(member_id)`);

    // Commodity table
    await client.query(`
      CREATE TABLE IF NOT EXISTS commodity (
        id SERIAL PRIMARY KEY,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        description TEXT,
        month INTEGER NOT NULL,
        year INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Commodity indexes
    await client.query(`CREATE INDEX IF NOT EXISTS idx_commodity_member_id ON commodity(member_id)`);

    // Loan repayments table
    await client.query(`
      CREATE TABLE IF NOT EXISTS loan_repayments (
        id SERIAL PRIMARY KEY,
        loan_id INTEGER REFERENCES loans(id) ON DELETE CASCADE,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        principal_paid NUMERIC(15,2) NOT NULL DEFAULT 0,
        interest_paid NUMERIC(15,2) NOT NULL DEFAULT 0,
        month INTEGER NOT NULL,
        year INTEGER NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Add description to loan_repayments (for custom repayment narration)
    await client.query(`
      ALTER TABLE loan_repayments ADD COLUMN IF NOT EXISTS description TEXT;
    `);

    // Repayment channel: ledger deduction vs. bank payment.
    await client.query(`
      ALTER TABLE loan_repayments ADD COLUMN IF NOT EXISTS is_bank BOOLEAN DEFAULT FALSE;
    `);

    // Loan repayments indexes
    await client.query(`CREATE INDEX IF NOT EXISTS idx_loan_repayments_member_id ON loan_repayments(member_id)`);

    // App settings table
    await client.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key VARCHAR(100) PRIMARY KEY,
        value TEXT NOT NULL,
        description TEXT
      );
    `);

    // Seed default loan interest rate and penalty rate if not already set
    await client.query(`
      INSERT INTO app_settings (key, value, description) VALUES
        ('loan_interest_rate', '5', 'Annual loan interest rate percentage'),
        ('loan_penalty_rate', '10', 'Penalty rate percentage for unpaid loan installments (default 10%)')
      ON CONFLICT (key) DO NOTHING;
    `);

    // Balance column configuration (fixed built-ins + admin-defined custom ones)
    await client.query(`
      CREATE TABLE IF NOT EXISTS balance_columns (
        id SERIAL PRIMARY KEY,
        key VARCHAR(100) UNIQUE NOT NULL,
        label VARCHAR(200) NOT NULL,
        type VARCHAR(20) DEFAULT 'custom',
        enabled BOOLEAN DEFAULT TRUE,
        sort_order INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Seed the five fixed columns (idempotent)
    await client.query(`
      INSERT INTO balance_columns (key, label, type, enabled, sort_order) VALUES
        ('savings',       'Savings',       'fixed', TRUE, 1),
        ('shares',        'Shares',        'fixed', TRUE, 2),
        ('loans',         'Loan Balance',  'fixed', TRUE, 3),
        ('loan_interest', 'Loan Interest', 'fixed', TRUE, 4),
        ('commodity',     'Commodity',     'fixed', TRUE, 5)
      ON CONFLICT (key) DO NOTHING;
    `);

    // Custom / "other" balance values per member (fixed columns are computed live)
    await client.query(`
      CREATE TABLE IF NOT EXISTS member_custom_balances (
        id SERIAL PRIMARY KEY,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        column_key VARCHAR(100) NOT NULL,
        amount NUMERIC(15,2) DEFAULT 0,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(member_id, column_key)
      );
    `);

    // Monthly per-member custom deduction amounts (Form Fee, Other Charges, etc.)
    await client.query(`
      CREATE TABLE IF NOT EXISTS monthly_deductions (
        id SERIAL PRIMARY KEY,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        column_key VARCHAR(100) NOT NULL,
        amount NUMERIC(15,2) DEFAULT 0,
        month INTEGER NOT NULL,
        year INTEGER NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(member_id, column_key, month, year)
      );
    `);

    // Per-member narration/notes for a given deduction month
    await client.query(`
      CREATE TABLE IF NOT EXISTS deduction_narrations (
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        narration TEXT,
        month INTEGER NOT NULL,
        year INTEGER NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (member_id, month, year)
      );
    `);

    // Deduction narrations indexes
    await client.query(`CREATE INDEX IF NOT EXISTS idx_deduction_narrations_member_month_year ON deduction_narrations(member_id, month, year)`);

    // Column definitions for monthly CSV upload (auto-registered on first upload)
    await client.query(`
      CREATE TABLE IF NOT EXISTS trans_columns (
        id SERIAL PRIMARY KEY,
        key VARCHAR(200) UNIQUE NOT NULL,
        label VARCHAR(300) NOT NULL,
        enabled BOOLEAN DEFAULT TRUE,
        sort_order INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Per-member, per-column, per-month values stored from CSV upload
    await client.query(`
      CREATE TABLE IF NOT EXISTS monthly_trans (
        id SERIAL PRIMARY KEY,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        column_key VARCHAR(200) NOT NULL,
        amount NUMERIC(15,2) DEFAULT 0,
        month INTEGER NOT NULL,
        year INTEGER NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(member_id, column_key, month, year)
      );
    `);

    // Monthly trans indexes
    await client.query(`CREATE INDEX IF NOT EXISTS idx_monthly_trans_composite ON monthly_trans(member_id, month, year, column_key)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_monthly_trans_member_lookup ON monthly_trans(member_id, column_key)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_monthly_trans_member_id ON monthly_trans(member_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_monthly_trans_month_year ON monthly_trans(month, year)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_monthly_trans_member_month_year ON monthly_trans(member_id, month, year)`);

    // Seed the standard columns matching the CSV header format (idempotent)
    await client.query(`
      INSERT INTO trans_columns (key, label, sort_order) VALUES
        ('savings_bf',          'SAVINGS B/F',                                   1),
        ('savings_add',         'ADD: Savings during the month',                 2),
        ('savings_add_bank',    'ADD: Savings during the month (Bank)',           3),
        ('savings_withdrawal',  'LESS: Withdrawal',                              4),
        ('savings_cf',          'Net Saving C/F',                                5),
        ('loan_bal_bf',         'Loan Prin. Bal. B/F',                           6),
        ('loan_granted',        'ADD: Loan Granted this Month (auto)',            7),
        ('loan_repayment',      'LESS: Loan Principal Repayment',                8),
        ('loan_repayment_bank', 'LESS: Loan Principal Repayment (Bank)',         9),
        ('loan_ledger_bal',     'LOAN LEDGER BAL.',                             10),
        ('loan_int_bf',         'Loan Interest Balance B/F',                    11),
        ('loan_int_charged',    'ADD:Interest charged on loan granted this month:',12),
        ('loan_int_paid',       'LESS: Loan Interest paid this month',          13),
        ('loan_int_paid_bank',  'LESS: Loan Interest Paid  (Bank)',             14),
        ('loan_int_cf',         'Loan Interest Balance C/F',                    15),
        ('comm_bal_bf',         'Commodity Sales Bal. B/F',                     16),
        ('comm_add',            'ADD: Comm. Sales During the Month',            17),
        ('comm_repayment',      'LESS: Commodity Sales Repayment ',             18),
        ('comm_repayment_bank', 'LESS: Comm. Sales Repay. (Bank)',              19),
        ('comm_bal_cf',         'COMM.  SALES BAL. C/F',                        20),
        ('form',                'FORM',                                         21),
        ('other_charges',       'OTHER CHARGES',                                22),
        ('total_deduction',     'TOTAL DEDUCTION',                              23)
      ON CONFLICT (key) DO NOTHING;
    `);

    // Password reset tokens (shared by admin and member accounts).
    // Only the SHA-256 hash of the token is stored.
    await client.query(`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id SERIAL PRIMARY KEY,
        user_type VARCHAR(10) NOT NULL CHECK (user_type IN ('admin', 'member')),
        user_id INTEGER NOT NULL,
        token_hash VARCHAR(64) NOT NULL UNIQUE,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_type, user_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_password_reset_hash ON password_reset_tokens(token_hash)`);

    // Optional contact email for administrator accounts so they can self-serve
    // a password reset (member accounts already have members.email).
    await client.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS email VARCHAR(200)`);

    // Member loan applications. A member chooses an amount and a fixed
    // repayment duration; an admin confirms the disbursement month and the
    // application becomes a real loan in the loans table.
    await client.query(`
      CREATE TABLE IF NOT EXISTS loan_applications (
        id SERIAL PRIMARY KEY,
        member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        amount NUMERIC(15,2) NOT NULL,
        duration_months INTEGER NOT NULL,
        purpose TEXT,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        disbursed_month INTEGER,
        disbursed_year INTEGER,
        loan_id INTEGER REFERENCES loans(id) ON DELETE SET NULL,
        reviewed_by VARCHAR(100),
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_loan_applications_member ON loan_applications(member_id, status)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_loan_applications_status ON loan_applications(status, created_at)`);

    await client.query('COMMIT');
    console.log('Migration completed successfully');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Migration failed:', err);
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  migrate().then(() => process.exit(0)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = migrate;
