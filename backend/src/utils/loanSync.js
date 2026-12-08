const { AUTO_DESCRIPTIONS, round2 } = require('./loanInterest');

/**
 * Apply a monthly deduction to a member's loans.
 *
 * - Money actually deducted counts, whether or not it matches the schedule.
 * - Interest portion reduces interest owed; the remainder stays as the loan
 *   interest balance (tracked in monthly_trans.loan_int_cf).
 * - Idempotent per loan/month/year: re-uploading a month adjusts the existing
 *   auto row by the delta instead of appending a duplicate.
 * - Oldest loan is paid first when a member has more than one.
 */
async function syncLoanRepayment(client, memberId, month, year, principalPaid, interestPaid, description) {
  let principalCash = Math.max(0, Number(principalPaid) || 0);
  let interestCash = Math.max(0, Number(interestPaid) || 0);
  if (principalCash <= 0 && interestCash <= 0) return;

  const loanRes = await client.query(
    `SELECT id, remaining_balance, total_interest, interest_paid, months_paid, months_remaining, status
     FROM loans
     WHERE member_id=$1
       AND (status='active' OR (status='cleared' AND interest_paid < total_interest))
     ORDER BY date_issued ASC, id ASC`,
    [memberId]
  );

  for (const loan of loanRes.rows) {
    if (principalCash <= 0 && interestCash <= 0) break;

    const remainingInterest = Math.max(0, Number(loan.total_interest) - Number(loan.interest_paid));
    const remainingPrincipal = Math.max(0, Number(loan.remaining_balance));

    const interestApplied = Math.min(interestCash, remainingInterest);
    const principalApplied = Math.min(principalCash, remainingPrincipal);
    if (interestApplied <= 0 && principalApplied <= 0) continue;

    const existingRes = await client.query(
      `SELECT id, principal_paid, interest_paid, description FROM loan_repayments
       WHERE loan_id=$1 AND month=$2 AND year=$3
         AND (description IS NULL OR description = ANY($4::text[]))
       ORDER BY id`,
      [loan.id, month, year, AUTO_DESCRIPTIONS]
    );

    const previous = existingRes.rows[0] || { principal_paid: 0, interest_paid: 0 };
    const extraRows = existingRes.rows.slice(1);
    if (extraRows.length) {
      await client.query('DELETE FROM loan_repayments WHERE id = ANY($1::int[])', [extraRows.map((r) => r.id)]);
    }

    // If this month is already recorded with the same cash amounts, leave the
    // recorded split alone. This keeps re-uploads idempotent even when the
    // loan's remaining interest is smaller than the monthly deduction.
    const unchangedInterest = existingRes.rows.length && round2(previous.interest_paid) === round2(interestCash);
    const unchangedPrincipal = existingRes.rows.length && round2(previous.principal_paid) === round2(principalCash);

    const recordedInterest = unchangedInterest
      ? Number(previous.interest_paid)
      : Math.min(interestCash, remainingInterest + Number(previous.interest_paid));
    const recordedPrincipal = unchangedPrincipal
      ? Number(previous.principal_paid)
      : Math.min(principalCash, remainingPrincipal + Number(previous.principal_paid));

    const deltaPrincipal = recordedPrincipal - Number(previous.principal_paid);
    const deltaInterest = recordedInterest - Number(previous.interest_paid);

    if (existingRes.rows.length) {
      await client.query(
        `UPDATE loan_repayments SET principal_paid=$1, interest_paid=$2, description=$3 WHERE id=$4`,
        [recordedPrincipal, recordedInterest, description || existingRes.rows[0].description || null, existingRes.rows[0].id]
      );
    } else {
      await client.query(
        `INSERT INTO loan_repayments (loan_id, member_id, principal_paid, interest_paid, month, year, description)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [loan.id, memberId, recordedPrincipal, recordedInterest, month, year, description || 'Synced from monthly deductions']
      );
    }

    const newInterestPaid = Math.min(
      Number(loan.total_interest),
      Math.max(0, Number(loan.interest_paid) + deltaInterest)
    );
    const newBalance = Math.max(0, Number(loan.remaining_balance) - deltaPrincipal);
    const monthsDelta = existingRes.rows.length ? 0 : 1;
    const newMonthsPaid = Number(loan.months_paid || 0) + monthsDelta;
    const newMonthsRemaining = Math.max(0, Number(loan.months_remaining || 0) - monthsDelta);
    const newStatus = newBalance <= 0 ? 'cleared' : 'active';

    await client.query(
      `UPDATE loans SET interest_paid=$1, remaining_balance=$2, months_paid=$3, months_remaining=$4, status=$5, updated_at=NOW() WHERE id=$6`,
      [newInterestPaid, newBalance, newMonthsPaid, newMonthsRemaining, newStatus, loan.id]
    );

    loan.interest_paid = newInterestPaid;
    loan.remaining_balance = newBalance;
    loan.months_paid = newMonthsPaid;
    loan.months_remaining = newMonthsRemaining;
    loan.status = newStatus;

    principalCash -= Math.min(principalCash, recordedPrincipal);
    interestCash -= Math.min(interestCash, recordedInterest);
  }
}

module.exports = { syncLoanRepayment };
