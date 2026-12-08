/**
 * Loan interest: flat 5% of principal, fixed at issue.
 *
 * Rules implemented here:
 *  - total_interest   = principal * rate               (fixed, never grows)
 *  - monthly_interest = total_interest / months        (fixed for every month)
 *  - interest owed    = total_interest - interest paid (capped at zero)
 *  - every actual interest payment reduces interest owed, whether or not it
 *    matches the scheduled monthly amount; the unpaid remainder is carried
 *    forward in the loan interest balance.
 *
 * This module is the single place that knows how to split a repayment and how
 * to refresh the `loans` cache from the `loan_repayments` record.
 */

const AUTO_DESCRIPTIONS = ['Auto-generated', 'Synced from monthly deductions'];

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function totalInterestFor(principal, rate) {
  return round2(Number(principal || 0) * Number(rate || 0));
}

function monthlyInterestFor(totalInterest, months) {
  const m = Number(months || 0);
  if (m <= 0) return 0;
  return round2(Number(totalInterest || 0) / m);
}

function interestRemaining(loan) {
  return Math.max(0, round2(Number(loan.total_interest || 0) - Number(loan.interest_paid || 0)));
}

/**
 * Split a cash repayment using the flat schedule. The interest component is the
 * scheduled monthly interest (or whatever is left of it), and the remainder is
 * principal. This is what imports should use instead of trusting a spreadsheet
 * interest column.
 */
function splitBySchedule(loan, cash) {
  const cashAmount = Math.max(0, round2(cash));
  const due = interestRemaining(loan);
  const scheduled = monthlyInterestFor(loan.total_interest, loan.months);
  const interest = Math.min(cashAmount, due, scheduled > 0 ? scheduled : due);
  return {
    interest: round2(interest),
    principal: round2(Math.max(0, cashAmount - interest)),
  };
}

/**
 * Recompute the cached loan fields from its repayment rows.
 * interest_paid is capped at total_interest; remaining_balance is capped at 0.
 * months_paid counts distinct repayment periods.
 */
async function refreshLoan(client, loanId) {
  const loanRes = await client.query('SELECT * FROM loans WHERE id=$1', [loanId]);
  const loan = loanRes.rows[0];
  if (!loan) return null;

  const sums = await client.query(`
    SELECT
      COALESCE(SUM(interest_paid), 0)  AS interest_paid,
      COALESCE(SUM(principal_paid), 0) AS principal_paid,
      COUNT(DISTINCT (year * 12 + month)) AS periods_paid
    FROM loan_repayments
    WHERE loan_id = $1
  `, [loanId]);

  const paidInterest = Math.min(
    Number(loan.total_interest || 0),
    round2(sums.rows[0].interest_paid)
  );
  const paidPrincipal = round2(sums.rows[0].principal_paid);
  const periodsPaid = Number(sums.rows[0].periods_paid) || 0;

  const remainingBalance = Math.max(0, round2(Number(loan.principal) - paidPrincipal));
  const months = Number(loan.months || 0);
  const monthsPaid = months > 0 ? Math.min(months, periodsPaid) : periodsPaid;
  const monthsRemaining = Math.max(0, months - monthsPaid);
  const fullySettled = remainingBalance <= 0 && paidInterest >= Number(loan.total_interest || 0);

  const updated = await client.query(`
    UPDATE loans
    SET interest_paid = $1,
        remaining_balance = $2,
        months_paid = $3,
        months_remaining = $4,
        status = $5,
        updated_at = NOW()
    WHERE id = $6
    RETURNING *
  `, [
    paidInterest,
    remainingBalance,
    monthsPaid,
    monthsRemaining,
    fullySettled ? 'cleared' : (remainingBalance <= 0 ? 'cleared' : 'active'),
    loanId,
  ]);

  return updated.rows[0];
}

module.exports = {
  AUTO_DESCRIPTIONS,
  round2,
  totalInterestFor,
  monthlyInterestFor,
  interestRemaining,
  splitBySchedule,
  refreshLoan,
};
