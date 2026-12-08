/**
 * Cap a generated standing loan deduction by what is actually still owed.
 *
 * The month generator repeats last month's loan line. Once a loan is cleared it
 * must stop collecting, and a final instalment must never exceed the balance.
 */
function capLoanDeduction(copied, owed) {
  const c = Number(copied) || 0;
  const o = Number(owed) || 0;
  if (c <= 0 || o <= 0) return 0;
  return Math.round(Math.min(c, o) * 100) / 100;
}

module.exports = { capLoanDeduction };
