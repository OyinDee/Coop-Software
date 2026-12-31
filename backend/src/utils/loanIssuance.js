const { propagateMemberBalances } = require('./propagateBalances');
const { rebuildMemberLoans } = require('./loanAllocation');

// Recalculate loan_ledger_bal and loan_int_cf from existing monthly_trans values.
async function recalcLoanTrans(client, member_id, month, year) {
  const res = await client.query(`
    SELECT column_key, amount FROM monthly_trans
    WHERE member_id=$1 AND month=$2 AND year=$3
      AND column_key IN ('loan_bal_bf','loan_granted','loan_repayment','loan_repayment_bank',
                         'loan_int_bf','loan_int_charged','loan_int_paid','loan_int_paid_bank')
  `, [member_id, month, year]);
  const v = {};
  for (const r of res.rows) v[r.column_key] = parseFloat(r.amount) || 0;

  const loanBefore  = (v.loan_bal_bf || 0) + (v.loan_granted || 0);
  const effRepay    = Math.min(v.loan_repayment || 0, loanBefore);
  const effRepayBnk = Math.min(v.loan_repayment_bank || 0, Math.max(0, loanBefore - effRepay));
  const loan_ledger_bal = Math.max(0, loanBefore - effRepay - effRepayBnk);

  const intBefore  = (v.loan_int_bf || 0) + (v.loan_int_charged || 0);
  const effIntPaid = Math.min(v.loan_int_paid || 0, intBefore);
  const effIntBnk  = Math.min(v.loan_int_paid_bank || 0, Math.max(0, intBefore - effIntPaid));
  const loan_int_cf = Math.max(0, intBefore - effIntPaid - effIntBnk);

  for (const [key, val] of [['loan_ledger_bal', loan_ledger_bal], ['loan_int_cf', loan_int_cf]]) {
    await client.query(`
      INSERT INTO monthly_trans (member_id, column_key, amount, month, year)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (member_id, column_key, month, year)
      DO UPDATE SET amount = EXCLUDED.amount, updated_at = NOW()
    `, [member_id, key, val, month, year]);
  }
}

function validationError(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

/**
 * Issue a loan inside the caller's transaction: insert the loan, record the
 * grant and interest charge in the ledger for the issued month, and re-derive
 * the member's loan position. Used by the admin "new loan" form and by
 * disbursing a member's loan application so both paths behave identically.
 */
async function issueLoanInTransaction(client, {
  memberId, principal, months, monthlyPayment, issuedMonth, issuedYear,
}) {
  const settingsRes = await client.query(
    "SELECT value FROM app_settings WHERE key = 'loan_interest_rate'"
  );
  const rate = settingsRes.rows[0] ? parseFloat(settingsRes.rows[0].value) / 100 : 0.05;

  const principalValue = Number(principal);
  let m;
  if (months) {
    m = parseInt(months, 10);
    if (m <= 0) throw validationError('months must be greater than 0');
  } else if (monthlyPayment) {
    const mp = parseFloat(monthlyPayment);
    if (mp <= 0) throw validationError('monthly_payment must be greater than 0');
    m = Math.ceil((principalValue * (1 + rate)) / mp);
  } else {
    throw validationError('Either months or monthly_payment required');
  }

  const monthly_principal = principalValue / m;
  const total_interest = principalValue * rate;
  const monthly_interest = total_interest / m;
  const issuedDate = new Date(Date.UTC(issuedYear, issuedMonth - 1, 1));

  const result = await client.query(`
    INSERT INTO loans (member_id, principal, months, remaining_balance, monthly_principal, total_interest, monthly_interest, interest_paid, months_paid, months_remaining, interest_rate, status, date_issued)
    VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,$3,$8,'active',$9)
    RETURNING *
  `, [memberId, principalValue, m, principalValue, monthly_principal, total_interest, monthly_interest, rate, issuedDate]);

  // loan_granted for the issued month (additive — supports multiple loans in one month)
  await client.query(`
    INSERT INTO monthly_trans (member_id, column_key, amount, month, year)
    VALUES ($1, 'loan_granted', $2, $3, $4)
    ON CONFLICT (member_id, column_key, month, year)
    DO UPDATE SET amount = monthly_trans.amount + EXCLUDED.amount, updated_at = NOW()
  `, [memberId, principalValue, issuedMonth, issuedYear]);

  // loan_int_charged for the issued month (flat-rate: full interest charged at inception)
  await client.query(`
    INSERT INTO monthly_trans (member_id, column_key, amount, month, year)
    VALUES ($1, 'loan_int_charged', $2, $3, $4)
    ON CONFLICT (member_id, column_key, month, year)
    DO UPDATE SET amount = monthly_trans.amount + EXCLUDED.amount, updated_at = NOW()
  `, [memberId, total_interest, issuedMonth, issuedYear]);

  await recalcLoanTrans(client, memberId, issuedMonth, issuedYear);
  await propagateMemberBalances(client, memberId, issuedMonth, issuedYear);
  await rebuildMemberLoans(client, memberId);

  return result.rows[0];
}

module.exports = { recalcLoanTrans, issueLoanInTransaction };
