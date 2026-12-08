const { round2, AUTO_DESCRIPTIONS } = require('./loanInterest');

const AUTO_TEXT = new Set([...AUTO_DESCRIPTIONS, 'Rebuilt from monthly ledger']);

/**
 * Pure allocation: derive one member's loan position from ledger rows.
 *
 * @param {Array} loans   loans of one member (id, principal, months, total_interest,
 *                        interest_paid, remaining_balance, date_issued, status)
 * @param {Array} trans   monthly_trans rows for the loan* payment keys
 * @param {Array} existing loan_repayments rows for the member
 * @returns {{rows, loanUpdates, unallocated, changed}}
 */
function allocateMember(loans, trans, existing) {
  const periods = new Map();
  for (const t of trans) {
    const key = `${t.year}-${String(t.month).padStart(2, '0')}`;
    if (!periods.has(key)) periods.set(key, { year: t.year, month: t.month, principal: 0, interest: 0 });
    const p = periods.get(key);
    if (t.column_key === 'loan_repayment' || t.column_key === 'loan_repayment_bank') p.principal += Number(t.amount) || 0;
    if (t.column_key === 'loan_int_paid' || t.column_key === 'loan_int_paid_bank') p.interest += Number(t.amount) || 0;
  }

  // date_issued is stored at 23:00 UTC on the last day of the previous month
  // (midnight Africa/Lagos); shift forward one hour before reading the month.
  const issued = new Map(loans.map((l) => {
    const d = new Date(new Date(l.date_issued).getTime() + 60 * 60 * 1000);
    return [l.id, d.getUTCFullYear() * 12 + d.getUTCMonth()];
  }));

  const alloc = new Map(loans.map((l) => [l.id, { int: 0, prin: 0, months: new Set() }]));
  const rows = [];
  const unallocated = { interest: 0, principal: 0 };

  // Repayments recorded against a specific loan by a person are authoritative:
  // keep them there and allocate only the remaining cash by age.
  const pinnedByPeriod = new Map();
  const pinnedKeys = new Set();
  for (const r of existing) {
    const isAuto = r.description == null || AUTO_TEXT.has(r.description);
    const a = alloc.get(r.loan_id);
    if (isAuto || !a) continue;
    const prin = round2(r.principal_paid);
    const int = round2(r.interest_paid);
    a.prin = round2(a.prin + prin);
    a.int = round2(a.int + int);
    a.months.add(`${r.year}-${r.month}`);
    const key = `${r.year}-${r.month}`;
    const p = pinnedByPeriod.get(key) || { principal: 0, interest: 0 };
    p.principal = round2(p.principal + prin);
    p.interest = round2(p.interest + int);
    pinnedByPeriod.set(key, p);
    pinnedKeys.add(`${r.loan_id}-${r.year}-${r.month}`);
    rows.push({ loan_id: r.loan_id, month: r.month, year: r.year, principal_paid: prin, interest_paid: int, description: r.description, is_bank: r.is_bank || false });
  }

  const sorted = [...periods.values()].sort((a, b) => a.year - b.year || a.month - b.month);
  for (const p of sorted) {
    const periodIndex = p.year * 12 + (p.month - 1);
    const pinned = pinnedByPeriod.get(`${p.year}-${p.month}`);
    let intLeft = round2(Math.max(0, p.interest - (pinned ? pinned.interest : 0)));
    let prinLeft = round2(Math.max(0, p.principal - (pinned ? pinned.principal : 0)));

    for (const l of loans) {
      if (intLeft <= 0 && prinLeft <= 0) break;
      if (periodIndex < issued.get(l.id)) continue;
      if (pinnedKeys.has(`${l.id}-${p.year}-${p.month}`)) continue;
      const a = alloc.get(l.id);

      const intTake = round2(Math.min(intLeft, Math.max(0, round2(l.total_interest) - a.int)));
      const prinTake = round2(Math.min(prinLeft, Math.max(0, round2(l.principal) - a.prin)));
      if (intTake <= 0 && prinTake <= 0) continue;

      a.int = round2(a.int + intTake);
      a.prin = round2(a.prin + prinTake);
      a.months.add(`${p.year}-${p.month}`);
      intLeft = round2(intLeft - intTake);
      prinLeft = round2(prinLeft - prinTake);
      rows.push({ loan_id: l.id, month: p.month, year: p.year, principal_paid: prinTake, interest_paid: intTake, is_bank: false });
    }
    unallocated.interest = round2(unallocated.interest + intLeft);
    unallocated.principal = round2(unallocated.principal + prinLeft);
  }

  const keyOf = (r) => `${r.loan_id}-${r.year}-${r.month}`;
  const oldKeys = existing.map(keyOf).sort().join('|');
  const newKeys = rows.map(keyOf).sort().join('|');
  let changed = existing.length !== rows.length || oldKeys !== newKeys;

  const loanUpdates = [];
  for (const l of loans) {
    const a = alloc.get(l.id);
    const newInterest = round2(a.int);
    const newBalance = round2(Math.max(0, round2(l.principal) - round2(a.prin)));
    const monthsPaid = Math.min(Number(l.months) || 0, a.months.size);
    const newStatus = newBalance <= 0 ? 'cleared' : (l.status === 'cleared' ? 'active' : l.status);
    if (Math.abs(newInterest - round2(l.interest_paid)) > 0.005 ||
        Math.abs(newBalance - round2(l.remaining_balance)) > 0.005 ||
        Number(l.months_paid || 0) !== monthsPaid) {
      changed = true;
    }
    loanUpdates.push({
      id: l.id,
      interest_paid: newInterest,
      remaining_balance: newBalance,
      months_paid: monthsPaid,
      months_remaining: Math.max(0, (Number(l.months) || 0) - monthsPaid),
      status: newStatus,
    });
  }

  return { rows, loanUpdates, unallocated, changed };
}

/**
 * Rebuild one member's loan position from the monthly ledger. Caller owns the
 * transaction. Returns null when the member has no loans.
 */
async function rebuildMemberLoans(client, memberId) {
  const loans = (await client.query(`
    SELECT id, principal, months, total_interest, interest_paid, remaining_balance,
           months_paid, date_issued, status
    FROM loans WHERE member_id=$1 ORDER BY date_issued, id
  `, [memberId])).rows;
  if (!loans.length) return null;

  const trans = (await client.query(`
    SELECT year, month, column_key, amount FROM monthly_trans
    WHERE member_id=$1 AND column_key IN ('loan_repayment','loan_repayment_bank','loan_int_paid','loan_int_paid_bank')
    ORDER BY year, month
  `, [memberId])).rows;

  const existing = (await client.query(`
    SELECT loan_id, month, year, principal_paid, interest_paid, description, is_bank
    FROM loan_repayments WHERE member_id=$1 ORDER BY id
  `, [memberId])).rows;

  const result = allocateMember(loans, trans, existing);

  for (const u of result.loanUpdates) {
    await client.query(`
      UPDATE loans SET interest_paid=$1, remaining_balance=$2, months_paid=$3,
        months_remaining=$4, status=$5, updated_at=NOW() WHERE id=$6
    `, [u.interest_paid, u.remaining_balance, u.months_paid, u.months_remaining, u.status, u.id]);
  }

  if (result.changed) {
    await client.query('DELETE FROM loan_repayments WHERE member_id=$1', [memberId]);
    for (const r of result.rows) {
      await client.query(`
        INSERT INTO loan_repayments (loan_id, member_id, month, year, principal_paid, interest_paid, description, is_bank)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      `, [r.loan_id, memberId, r.month, r.year, r.principal_paid, r.interest_paid,
          r.description || 'Rebuilt from monthly ledger', r.is_bank || false]);
    }
  }

  return result;
}

module.exports = { allocateMember, rebuildMemberLoans };
