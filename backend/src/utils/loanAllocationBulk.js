const { allocateMember } = require('./loanAllocation');

/**
 * Rebuild loan caches and repayment history for many members using a handful
 * of queries instead of three per member.
 *
 * Caller owns the transaction. Pass memberIds to scope it; omit for everyone.
 * Returns a small summary.
 */
async function rebuildLoansBulk(client, memberIds) {
  const scoped = Array.isArray(memberIds) && memberIds.length > 0;
  const params = scoped ? [memberIds] : [];
  const where = scoped ? 'WHERE member_id = ANY($1::int[])' : '';
  const and = scoped ? 'AND member_id = ANY($1::int[])' : '';

  const loans = (await client.query(`
    SELECT id, member_id, principal, months, total_interest, interest_paid, remaining_balance,
           months_paid, date_issued, status
    FROM loans ${where}
    ORDER BY member_id, date_issued, id
  `, params)).rows;

  const trans = (await client.query(`
    SELECT member_id, year, month, column_key, amount FROM monthly_trans
    WHERE column_key IN ('loan_repayment','loan_repayment_bank','loan_int_paid','loan_int_paid_bank')
      ${and}
    ORDER BY member_id, year, month
  `, params)).rows;

  const reps = (await client.query(`
    SELECT member_id, loan_id, month, year, principal_paid, interest_paid, description, is_bank
    FROM loan_repayments ${where}
    ORDER BY member_id, id
  `, params)).rows;

  const group = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.member_id)) m.set(r.member_id, []);
      m.get(r.member_id).push(r);
    }
    return m;
  };
  const loansBy = group(loans);
  const transBy = group(trans);
  const repsBy = group(reps);

  const updates = [];
  const deleteMembers = [];
  const inserts = [];
  let membersChanged = 0;

  for (const [memberId, memberLoans] of loansBy) {
    const existing = repsBy.get(memberId) || [];
    const result = allocateMember(memberLoans, transBy.get(memberId) || [], existing);
    updates.push(...result.loanUpdates);
    if (!result.changed) continue;
    membersChanged++;
    deleteMembers.push(memberId);
    for (const r of result.rows) inserts.push({ member_id: memberId, ...r });
  }

  const chunked = async (items, size, fn) => {
    for (let i = 0; i < items.length; i += size) await fn(items.slice(i, i + size));
  };

  await chunked(updates, 500, async (batch) => {
    const values = batch.map((_, i) =>
      `($${i * 6 + 1}::int,$${i * 6 + 2}::numeric,$${i * 6 + 3}::numeric,$${i * 6 + 4}::int,$${i * 6 + 5}::int,$${i * 6 + 6}::text)`
    ).join(',');
    const flat = batch.flatMap((u) => [u.id, u.interest_paid, u.remaining_balance, u.months_paid, u.months_remaining, u.status]);
    await client.query(`
      UPDATE loans AS l SET interest_paid=v.interest_paid, remaining_balance=v.remaining_balance,
        months_paid=v.months_paid, months_remaining=v.months_remaining, status=v.status, updated_at=NOW()
      FROM (VALUES ${values}) AS v(id, interest_paid, remaining_balance, months_paid, months_remaining, status)
      WHERE l.id = v.id
    `, flat);
  });

  await chunked(deleteMembers, 500, async (batch) => {
    await client.query('DELETE FROM loan_repayments WHERE member_id = ANY($1::int[])', [batch]);
  });

  await chunked(inserts, 400, async (batch) => {
    const values = batch.map((_, i) =>
      `($${i * 8 + 1}::int,$${i * 8 + 2}::int,$${i * 8 + 3}::int,$${i * 8 + 4}::int,$${i * 8 + 5}::numeric,$${i * 8 + 6}::numeric,$${i * 8 + 7}::text,$${i * 8 + 8}::boolean)`
    ).join(',');
    const flat = batch.flatMap((r) => [r.loan_id, r.member_id, r.month, r.year,
      r.principal_paid, r.interest_paid, r.description || 'Rebuilt from monthly ledger', r.is_bank || false]);
    await client.query(`
      INSERT INTO loan_repayments (loan_id, member_id, month, year, principal_paid, interest_paid, description, is_bank)
      VALUES ${values}
    `, flat);
  });

  return {
    membersChecked: loansBy.size,
    membersChanged,
    loansUpdated: updates.length,
    rowsDeleted: deleteMembers.length,
    rowsInserted: inserts.length,
  };
}

module.exports = { rebuildLoansBulk };
