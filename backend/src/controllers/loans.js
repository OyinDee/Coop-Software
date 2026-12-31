const db = require('../db');
const { propagateMemberBalances } = require('../utils/propagateBalances');
const { rebuildMemberLoans } = require('../utils/loanAllocation');
const { recalcLoanTrans, issueLoanInTransaction } = require('../utils/loanIssuance');

async function getLoans(req, res) {
  try {
    const result = await db.query(`
      SELECT l.*, m.full_name, m.ledger_no,
        COALESCE((
          SELECT SUM(principal_paid) FROM loan_repayments WHERE loan_id = l.id
        ), 0) AS principal_repaid,
        CASE 
          WHEN l.months_remaining > 0 THEN ROUND(l.remaining_balance / GREATEST(1, l.months_remaining)::numeric, 2)
          ELSE 0
        END as calculated_monthly_payment
      FROM loans l
      JOIN members m ON m.id = l.member_id
      WHERE l.status = 'active'
        OR (l.status = 'cleared' AND l.interest_paid < l.total_interest)
      ORDER BY l.created_at DESC
    `);
    res.json({ loans: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function getMemberLoans(req, res) {
  const { memberId } = req.params;
  try {
    const result = await db.query(
      `SELECT l.*,
        COALESCE((
          SELECT SUM(principal_paid) FROM loan_repayments WHERE loan_id = l.id
        ), 0) AS principal_repaid,
        CASE 
          WHEN l.months_remaining > 0 THEN ROUND(l.remaining_balance / GREATEST(1, l.months_remaining)::numeric, 2)
          ELSE 0
        END as calculated_monthly_payment
       FROM loans l WHERE l.member_id = $1 ORDER BY l.created_at ASC`,
      [memberId]
    );
    res.json({ loans: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function createLoan(req, res) {
  const { member_id, principal, months, monthly_payment, month, year } = req.body;
  if (!member_id || !principal) {
    return res.status(400).json({ error: 'member_id and principal are required' });
  }

  // FIX #8: Validate principal is positive
  const principalValue = parseFloat(principal);
  if (principalValue <= 0) {
    return res.status(400).json({ error: 'principal must be greater than 0' });
  }

  // Month/year when loan is issued (default: current month)
  const now = new Date();
  const issuedMonth = parseInt(month) || (now.getMonth() + 1);
  const issuedYear  = parseInt(year)  || now.getFullYear();

  // Validate month/year
  if (issuedMonth < 1 || issuedMonth > 12 || issuedYear < 2000 || issuedYear > 9999) {
    return res.status(400).json({ error: 'Invalid issued month/year' });
  }

  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    const loan = await issueLoanInTransaction(client, {
      memberId: member_id,
      principal: principalValue,
      months,
      monthlyPayment: monthly_payment,
      issuedMonth,
      issuedYear,
    });

    await client.query('COMMIT');
    res.status(201).json({ loan });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(err.status || 500).json({ error: err.message });
  } finally {
    client.release();
  }
}

async function updateLoan(req, res) {
  const { id } = req.params;
  const { status } = req.body;
  try {
    const result = await db.query(
      'UPDATE loans SET status=$1, updated_at=NOW() WHERE id=$2 RETURNING *',
      [status, id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Loan not found' });
    res.json({ loan: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function deleteLoan(req, res) {
  const { id } = req.params;

  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    // Get the loan record before deletion
    const oldRecord = await client.query('SELECT * FROM loans WHERE id=$1', [id]);
    if (!oldRecord.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Not found' });
    }

    const old = oldRecord.rows[0];
    const oldPrincipal = parseFloat(old.principal);
    const oldTotalInterest = parseFloat(old.total_interest) || 0;

    // date_issued is stored at 23:00 UTC on the last day of the previous month
    // (midnight Africa/Lagos); shift forward one hour before reading the month.
    const issuedDate  = old.date_issued ? new Date(new Date(old.date_issued).getTime() + 60 * 60 * 1000) : new Date();
    const issuedMonth = issuedDate.getUTCMonth() + 1;
    const issuedYear  = issuedDate.getUTCFullYear();

    // Delete from loans table
    await client.query('DELETE FROM loans WHERE id=$1', [id]);

    // Reduce loan_granted and loan_int_charged for the issued month
    await client.query(`
      INSERT INTO monthly_trans (member_id, column_key, amount, month, year)
      VALUES ($1, 'loan_granted', $2, $3, $4)
      ON CONFLICT (member_id, column_key, month, year)
      DO UPDATE SET amount = GREATEST(0, monthly_trans.amount - EXCLUDED.amount), updated_at = NOW()
    `, [old.member_id, oldPrincipal, issuedMonth, issuedYear]);

    await client.query(`
      INSERT INTO monthly_trans (member_id, column_key, amount, month, year)
      VALUES ($1, 'loan_int_charged', $2, $3, $4)
      ON CONFLICT (member_id, column_key, month, year)
      DO UPDATE SET amount = GREATEST(0, monthly_trans.amount - EXCLUDED.amount), updated_at = NOW()
    `, [old.member_id, oldTotalInterest, issuedMonth, issuedYear]);

    // Recalculate loan_ledger_bal and loan_int_cf
    await recalcLoanTrans(client, old.member_id, issuedMonth, issuedYear);

    // Re-derive the remaining loans and carry the corrected balance forward.
    await rebuildMemberLoans(client, old.member_id);
    await propagateMemberBalances(client, old.member_id, issuedMonth, issuedYear);

    await client.query('COMMIT');
    res.json({ message: 'Deleted' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
}

async function addRepayment(req, res) {
  const { id } = req.params;
  const { month, year, principal_paid, interest_paid, description, is_bank } = req.body;
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const loanRes = await client.query('SELECT * FROM loans WHERE id=$1 FOR UPDATE', [id]);
    const loan = loanRes.rows[0];
    if (!loan) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Loan not found' }); }

    // FIX #5: Fix logic - check if interest is still owed
    const interestStillOwed = parseFloat(loan.total_interest) - parseFloat(loan.interest_paid) > 0;
    if (loan.status === 'cleared' && !interestStillOwed) {
      await client.query('ROLLBACK'); return res.status(400).json({ error: 'Loan is fully settled' });
    }

    const now = new Date();
    const repMonth = parseInt(month, 10) || (now.getMonth() + 1);
    const repYear = parseInt(year, 10) || now.getFullYear();
    if (repMonth < 1 || repMonth > 12 || repYear < 2000 || repYear > 9999) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invalid repayment month/year' });
    }

    // date_issued is stored at 23:00 UTC on the last day of the previous month
    // (midnight Africa/Lagos); shift forward one hour before reading the month,
    // otherwise the first allowed repayment lands a month too early.
    const issuedDate = loan.date_issued
      ? new Date(new Date(loan.date_issued).getTime() + 60 * 60 * 1000)
      : new Date();
    const issuedMonth = issuedDate.getUTCMonth() + 1;
    const issuedYear = issuedDate.getUTCFullYear();
    
    let firstRepaymentMonth = issuedMonth + 1;
    let firstRepaymentYear = issuedYear;
    if (firstRepaymentMonth > 12) {
      firstRepaymentMonth = 1;
      firstRepaymentYear += 1;
    }

    // FIX #6: Better month comparison using absolute month count
    const repaymentPeriod = repYear * 12 + repMonth;
    const firstAllowedPeriod = firstRepaymentYear * 12 + firstRepaymentMonth;
    if (repaymentPeriod < firstAllowedPeriod) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `Repayment starts from ${String(firstRepaymentMonth).padStart(2, '0')}/${firstRepaymentYear}`,
      });
    }

    const remainingBalance = parseFloat(loan.remaining_balance) || 0;
    const totalInterest = parseFloat(loan.total_interest) || 0;
    const interestPaidSoFar = parseFloat(loan.interest_paid) || 0;
    const interestRemaining = Math.max(0, totalInterest - interestPaidSoFar);

    // FIX #7: Better NaN handling for parsed values
    const requestedPrincipal = principal_paid !== undefined
      ? Math.max(0, parseFloat(principal_paid) || 0)
      : Math.max(0, parseFloat(loan.monthly_principal) || 0);
    const requestedInterest = interest_paid !== undefined
      ? Math.max(0, parseFloat(interest_paid) || 0)
      : Math.max(0, parseFloat(loan.monthly_interest) || 0);

    const principalAmount = loan.status === 'cleared'
      ? 0
      : Math.min(Math.max(0, requestedPrincipal || 0), remainingBalance);
    const interestAmount = Math.min(Math.max(0, requestedInterest || 0), interestRemaining);

    if (principalAmount <= 0 && interestAmount <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No payable amount remains for this loan' });
    }

    const newBalance = Math.max(0, remainingBalance - principalAmount);
    const shouldCountInstallment = principalAmount > 0 || (loan.status !== 'active' && interestAmount > 0);
    const newMonthsRemaining = shouldCountInstallment
      ? Math.max(0, (loan.months_remaining || loan.months) - 1)
      : Math.max(0, loan.months_remaining || loan.months);
    const newInterestPaid = Math.min(totalInterest, interestPaidSoFar + interestAmount);
    const newMonthsPaid = shouldCountInstallment ? loan.months_paid + 1 : loan.months_paid;
    
    // Determine final status
    const newStatus = newBalance <= 0 ? 'cleared' : 'active';
    const fullySettled = newBalance <= 0 && newInterestPaid >= parseFloat(loan.total_interest);
    const finalStatus = fullySettled ? 'cleared' : newStatus;

    await client.query(`
      UPDATE loans SET remaining_balance=$1, interest_paid=$2, months_paid=$3, months_remaining=$4, status=$5, updated_at=NOW()
      WHERE id=$6
    `, [newBalance, newInterestPaid, newMonthsPaid, newMonthsRemaining, finalStatus, id]);

    // FIX #10: Record repayment in loan_repayments table
    // A repayment entered against a named loan is pinned there, so give it a
    // non-auto description that the ledger rebuild will preserve.
    await client.query(`
      INSERT INTO loan_repayments (loan_id, member_id, principal_paid, interest_paid, month, year, description, is_bank)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    `, [id, loan.member_id, principalAmount, interestAmount, repMonth, repYear, description || 'Manual Repayment', is_bank || false]);

    const principalKey = is_bank ? 'loan_repayment_bank' : 'loan_repayment';
    const interestKey = is_bank ? 'loan_int_paid_bank' : 'loan_int_paid';

    // FIX #10: Update monthly_trans with repayment amounts
    if (principalAmount > 0) {
      await client.query(`
        INSERT INTO monthly_trans (member_id, column_key, amount, month, year)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (member_id, column_key, month, year)
        DO UPDATE SET amount = monthly_trans.amount + EXCLUDED.amount, updated_at = NOW()
      `, [loan.member_id, principalKey, principalAmount, repMonth, repYear]);
    }

    if (interestAmount > 0) {
      await client.query(`
        INSERT INTO monthly_trans (member_id, column_key, amount, month, year)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (member_id, column_key, month, year)
        DO UPDATE SET amount = monthly_trans.amount + EXCLUDED.amount, updated_at = NOW()
      `, [loan.member_id, interestKey, interestAmount, repMonth, repYear]);
    }

    // FIX #1: Recalculate loan_ledger_bal and loan_int_cf for the repayment month
    await recalcLoanTrans(client, loan.member_id, repMonth, repYear);

    // Propagate balances forward to subsequent months
    await propagateMemberBalances(client, loan.member_id, repMonth, repYear);

    // Keep the rest of the member's loans consistent with the ledger.
    await rebuildMemberLoans(client, loan.member_id);

    await client.query('COMMIT');
    res.json({ message: 'Repayment recorded', newBalance, newStatus: finalStatus });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
}

async function getRepayments(req, res) {
  const { id } = req.params;
  try {
    const loanRes = await db.query(`
      SELECT l.*, m.full_name, m.ledger_no
      FROM loans l JOIN members m ON m.id = l.member_id
      WHERE l.id = $1
    `, [id]);
    if (!loanRes.rows[0]) return res.status(404).json({ error: 'Loan not found' });

    const repayRes = await db.query(`
      SELECT * FROM loan_repayments WHERE loan_id = $1 ORDER BY year ASC, month ASC, created_at ASC
    `, [id]);

    res.json({ loan: loanRes.rows[0], repayments: repayRes.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ── Member loan applications (admin side) ────────────────────────────────────

async function getLoanApplications(req, res) {
  try {
    const result = await db.query(`
      SELECT a.*, m.full_name, m.ledger_no, m.staff_no,
        COALESCE((
          SELECT SUM(l.monthly_principal + l.monthly_interest)
          FROM loans l
          WHERE l.member_id = a.member_id AND l.status = 'active'
        ), 0) AS current_monthly_repayment
      FROM loan_applications a
      JOIN members m ON m.id = a.member_id
      ORDER BY CASE WHEN a.status = 'pending' THEN 0 ELSE 1 END, a.created_at DESC, a.id DESC
    `);
    res.json({ applications: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function disburseLoanApplication(req, res) {
  const { id } = req.params;
  const body = req.body || {};
  const now = new Date();
  const issuedMonth = body.month === undefined || body.month === '' ? now.getMonth() + 1 : Number(body.month);
  const issuedYear = body.year === undefined || body.year === '' ? now.getFullYear() : Number(body.year);

  if (!Number.isInteger(issuedMonth) || issuedMonth < 1 || issuedMonth > 12) {
    return res.status(400).json({ error: 'Disbursement month must be between 1 and 12' });
  }
  if (!Number.isInteger(issuedYear) || issuedYear < 2000 || issuedYear > 9999) {
    return res.status(400).json({ error: 'Disbursement year must be a valid 4-digit year' });
  }

  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    const appRes = await client.query('SELECT * FROM loan_applications WHERE id=$1 FOR UPDATE', [id]);
    const app = appRes.rows[0];
    if (!app) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Application not found' });
    }
    if (app.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `This application has already been ${app.status}` });
    }

    const loan = await issueLoanInTransaction(client, {
      memberId: app.member_id,
      principal: parseFloat(app.amount),
      months: app.duration_months,
      issuedMonth,
      issuedYear,
    });

    const updated = await client.query(`
      UPDATE loan_applications
      SET status='disbursed', loan_id=$1, disbursed_month=$2, disbursed_year=$3,
          reviewed_by=$4, reviewed_at=NOW(), updated_at=NOW()
      WHERE id=$5
      RETURNING *
    `, [loan.id, issuedMonth, issuedYear, req.admin.username || 'admin', id]);

    await client.query('COMMIT');
    res.json({ application: updated.rows[0], loan });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(err.status || 500).json({ error: err.message });
  } finally {
    client.release();
  }
}

async function rejectLoanApplication(req, res) {
  const { id } = req.params;
  try {
    const result = await db.query(`
      UPDATE loan_applications
      SET status='rejected', reviewed_by=$1, reviewed_at=NOW(), updated_at=NOW()
      WHERE id=$2 AND status='pending'
      RETURNING *
    `, [req.admin.username || 'admin', id]);
    if (!result.rows[0]) {
      const exists = await db.query('SELECT status FROM loan_applications WHERE id=$1', [id]);
      if (!exists.rows[0]) return res.status(404).json({ error: 'Application not found' });
      return res.status(409).json({ error: `This application has already been ${exists.rows[0].status}` });
    }
    res.json({ application: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

module.exports = {
  getLoans, getMemberLoans, createLoan, updateLoan, deleteLoan, addRepayment, getRepayments,
  getLoanApplications, disburseLoanApplication, rejectLoanApplication,
};
