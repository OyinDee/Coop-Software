import { useEffect, useState } from 'react';
import Layout from '../components/Layout';
import api from '../api';
import { fmtNGN, fmtDate } from '../utils/format';
import { useToast } from '../context/ToastContext';

const CURRENT_MONTH = new Date().getMonth() + 1;
const CURRENT_YEAR = new Date().getFullYear();

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const LOAN_DURATIONS = [3, 6, 12, 18, 24];

function applicationStatus(app) {
  if (app.status === 'disbursed') {
    return { label: 'Disbursed', className: 'badge-green' };
  }
  if (app.status === 'rejected') {
    return { label: 'Rejected', className: 'badge-red' };
  }
  return { label: 'Pending', className: 'badge-amber' };
}

function transactionRows(summary) {
  if (!summary) return [];
  return [
    { label: 'Savings added', value: summary.savings_add + summary.savings_add_bank },
    { label: 'Savings withdrawn', value: summary.savings_withdrawal },
    { label: 'Loan granted', value: summary.loan_granted },
    { label: 'Loan repayment', value: summary.loan_repayment + summary.loan_repayment_bank },
    { label: 'Loan interest charged', value: summary.loan_int_charged },
    { label: 'Loan interest paid', value: summary.loan_int_paid + summary.loan_int_paid_bank },
    { label: 'Commodity added', value: summary.comm_add },
    { label: 'Commodity repayment', value: summary.comm_repayment + summary.comm_repayment_bank },
    { label: 'Form fee', value: summary.form },
    { label: 'Other charges', value: summary.other_charges },
  ].filter((row) => row.value !== 0);
}

export default function MemberPortal() {
  const toast = useToast();
  const [month, setMonth] = useState(CURRENT_MONTH);
  const [year, setYear] = useState(CURRENT_YEAR);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [downloading, setDownloading] = useState(false);

  // Bank details
  const [profile, setProfile] = useState(null);
  const [fullName, setFullName] = useState('');
  const [bank, setBank] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [savingBank, setSavingBank] = useState(false);

  // Loan application
  const [applications, setApplications] = useState([]);
  const [appAmount, setAppAmount] = useState('');
  const [appDuration, setAppDuration] = useState(12);
  const [appPurpose, setAppPurpose] = useState('');
  const [submittingApp, setSubmittingApp] = useState(false);

  const loadAccountSide = async () => {
    try {
      const [p, a] = await Promise.all([
        api.get('/portal/me'),
        api.get('/portal/loan-applications'),
      ]);
      setProfile(p.data.member);
      setBank(p.data.member.bank || '');
      setAccountNumber(p.data.member.account_number || '');
      setApplications(a.data.applications || []);
    } catch (err) {
      toast(err.response?.data?.error || 'Could not load your bank details', 'error');
    }
  };

  useEffect(() => {
    loadAccountSide();
  }, []);

  const saveBankDetails = async (e) => {
    e.preventDefault();
    setSavingBank(true);
    try {
      const r = await api.put('/portal/bank-details', {
        full_name: fullName,
        bank,
        account_number: accountNumber,
      });
      setProfile(r.data.member);
      setFullName('');
      toast('Bank details updated');
    } catch (err) {
      toast(err.response?.data?.error || 'Could not update bank details', 'error');
    } finally {
      setSavingBank(false);
    }
  };

  const applyForLoan = async (e) => {
    e.preventDefault();
    setSubmittingApp(true);
    try {
      await api.post('/portal/loan-applications', {
        amount: Number(appAmount),
        duration_months: Number(appDuration),
        purpose: appPurpose,
      });
      setAppAmount('');
      setAppPurpose('');
      toast('Loan application submitted');
      const a = await api.get('/portal/loan-applications');
      setApplications(a.data.applications || []);
    } catch (err) {
      toast(err.response?.data?.error || 'Could not submit application', 'error');
    } finally {
      setSubmittingApp(false);
    }
  };

  const downloadPdf = async () => {
    setDownloading(true);
    try {
      const r = await api.get('/portal/statement.pdf', {
        params: { month, year },
        responseType: 'blob',
      });
      const disposition = r.headers['content-disposition'] || '';
      const match = disposition.match(/filename="?([^";]+)"?/i);
      const filename = match
        ? match[1]
        : `statement-${year}-${String(month).padStart(2, '0')}.pdf`;
      const url = window.URL.createObjectURL(r.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      toast('Could not build your PDF. Please try again.', 'error');
    } finally {
      setDownloading(false);
    }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    setSavingPassword(true);
    try {
      await api.post('/portal/change-password', {
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      toast('Password updated');
    } catch (err) {
      toast(err.response?.data?.error || 'Could not update password', 'error');
    } finally {
      setSavingPassword(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api.get('/portal/monthly', { params: { month, year } })
      .then((r) => { if (!cancelled) setData(r.data); })
      .catch((err) => { if (!cancelled) setError(err.response?.data?.error || 'Could not load your statement'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [month, year]);

  const member = data?.member;
  const summary = data?.summary;
  const rows = transactionRows(summary);
  const commodities = data?.commodities || [];

  const balances = [
    { label: 'Savings balance', value: summary?.savings_cf, className: 'td-green' },
    { label: 'Loan balance', value: summary?.loan_ledger_bal, className: 'td-red' },
    { label: 'Interest due', value: summary?.loan_int_cf, className: 'td-amber' },
    { label: 'Commodity balance', value: summary?.comm_bal_cf, className: 'td-gold' },
  ];

  return (
    <Layout
      variant="member"
      title="My Account"
      actions={(
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            className="form-input"
            style={{ height: 34, minWidth: 120 }}
            value={month}
            onChange={(e) => setMonth(Number(e.target.value))}
          >
            {MONTH_NAMES.map((name, i) => (
              <option key={name} value={i + 1}>{name}</option>
            ))}
          </select>
          <input
            className="form-input"
            type="number"
            min="2000"
            max="9999"
            style={{ height: 34, width: 92 }}
            value={year}
            onChange={(e) => setYear(Number(e.target.value || CURRENT_YEAR))}
          />
          <button className="btn btn-primary btn-sm" onClick={downloadPdf} disabled={downloading || loading || !summary}>
            {downloading ? 'Preparing…' : 'Save as PDF'}
          </button>
        </div>
      )}
    >
      <div className="page-header">
        <div>
          <div className="page-eyebrow">{member?.ledger_no ? `Ledger ${member.ledger_no}` : 'Member statement'}</div>
          <div className="page-title">{MONTH_NAMES[month - 1]} {year} Statement</div>
        </div>
      </div>

      {error && (
        <div className="info-box" style={{ borderColor: 'rgba(241,96,96,.4)', color: 'var(--red)', marginBottom: 20 }}>
          {error}
        </div>
      )}

      {loading ? (
        <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>Loading your statement…</div>
      ) : !summary ? (
        <div className="info-box">Data for {MONTH_NAMES[month - 1]} {year} is not available yet.</div>
      ) : (
        <>
          <div className="card" style={{ marginBottom: 20 }}>
            <div className="card-title" style={{ marginBottom: 12 }}>Member</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: 16 }}>
              <div>
                <div style={{ fontSize: 10, letterSpacing: 1.5, textTransform: 'uppercase', color: 'var(--faint)', marginBottom: 4 }}>Name</div>
                <div style={{ overflowWrap: 'anywhere' }}>{member?.full_name}</div>
              </div>
              <div>
                <div style={{ fontSize: 10, letterSpacing: 1.5, textTransform: 'uppercase', color: 'var(--faint)', marginBottom: 4 }}>Ledger No</div>
                <div className="td-mono td-gold">{member?.ledger_no}</div>
              </div>
              <div>
                <div style={{ fontSize: 10, letterSpacing: 1.5, textTransform: 'uppercase', color: 'var(--faint)', marginBottom: 4 }}>Staff No</div>
                <div className="td-mono">{member?.staff_no || '—'}</div>
              </div>
              <div>
                <div style={{ fontSize: 10, letterSpacing: 1.5, textTransform: 'uppercase', color: 'var(--faint)', marginBottom: 4 }}>Email</div>
                <div style={{ overflowWrap: 'anywhere' }}>{member?.email || '—'}</div>
              </div>
            </div>
          </div>

          {!data.hasData || rows.length === 0 ? (
            <div className="info-box">Data for {MONTH_NAMES[month - 1]} {year} is not available yet.</div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: 14, marginBottom: 20 }}>
                {balances.map((item) => (
                  <div className="card" key={item.label}>
                    <div style={{ fontSize: 10, letterSpacing: 1.5, textTransform: 'uppercase', color: 'var(--faint)', marginBottom: 8 }}>
                      {item.label}
                    </div>
                    <div className={item.className} style={{ fontSize: 20, fontFamily: 'var(--serif)', overflowWrap: 'anywhere' }}>
                      {fmtNGN(item.value || 0)}
                    </div>
                  </div>
                ))}
              </div>

              <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
                  <div className="card-title" style={{ marginBottom: 4 }}>Transactions for {MONTH_NAMES[month - 1]} {year}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    Total deduction this month: <strong>{fmtNGN(summary.total_deduction || 0)}</strong>
                  </div>
                </div>
                <table className="data-table">
                  <thead>
                    <tr><th>Transaction</th><th style={{ textAlign: 'right' }}>Amount</th></tr>
                  </thead>
                  <tbody>
                    {rows.length === 0 ? (
                      <tr><td colSpan="2" style={{ textAlign: 'center', padding: 28, color: 'var(--muted)' }}>No transactions were recorded for this month.</td></tr>
                    ) : rows.map((row) => (
                      <tr key={row.label}>
                        <td>{row.label}</td>
                        <td className="td-mono" style={{ textAlign: 'right' }}>{fmtNGN(row.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ marginTop: 14, fontSize: 11, color: 'var(--faint)' }}>
                This is the same statement sent to your email each month. Contact the cooperative office if anything looks wrong.
              </div>

              {commodities.length > 0 && (
                <div className="card" style={{ padding: 0, overflow: 'hidden', marginTop: 20 }}>
                  <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
                    <div className="card-title" style={{ marginBottom: 4 }}>Commodity &amp; Gadgets</div>
                    <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                      Purchases recorded for {MONTH_NAMES[month - 1]} {year}
                    </div>
                  </div>
                  <table className="data-table">
                    <thead>
                      <tr><th>Item</th><th style={{ textAlign: 'right' }}>Amount</th></tr>
                    </thead>
                    <tbody>
                      {commodities.map((item, i) => (
                        <tr key={item.id ?? i}>
                          <td>{item.description || 'Commodity / gadget purchase'}</td>
                          <td className="td-mono" style={{ textAlign: 'right' }}>{fmtNGN(item.amount || 0)}</td>
                        </tr>
                      ))}
                      <tr>
                        <td style={{ fontWeight: 700 }}>Total commodity purchases</td>
                        <td className="td-mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                          {fmtNGN(commodities.reduce((sum, item) => sum + (Number(item.amount) || 0), 0))}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          <div className="card" style={{ marginTop: 24, maxWidth: 460 }}>
            <div className="card-title" style={{ marginBottom: 4 }}>Change password</div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14 }}>
              You are currently using the default password. Choose a new one to keep your statement private.
            </div>
            <form onSubmit={changePassword}>
              <div className="form-group">
                <label className="form-label">Current password</label>
                <input
                  className="form-input"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </div>
              <div className="form-group" style={{ marginBottom: 16 }}>
                <label className="form-label">New password</label>
                <input
                  className="form-input"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  minLength={6}
                  required
                />
              </div>
              <button className="btn btn-primary" type="submit" disabled={savingPassword}>
                {savingPassword ? 'Saving…' : 'Update password'}
              </button>
            </form>
          </div>
        </>
      )}

      {/* Apply for a loan */}
      <div className="card" style={{ marginTop: 24 }}>
        <div className="card-title" style={{ marginBottom: 4 }}>Apply for a loan</div>
        <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14 }}>
          Enter the amount you need and choose a repayment duration. The cooperative office reviews your application and confirms the month it is disbursed.
        </div>
        <form onSubmit={applyForLoan} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="form-group" style={{ margin: 0, flex: '1 1 180px', minWidth: 160 }}>
            <label className="form-label" htmlFor="loan-amount">Amount (₦)</label>
            <input
              id="loan-amount"
              className="form-input"
              type="number"
              min="1"
              step="0.01"
              placeholder="e.g. 100000"
              value={appAmount}
              onChange={(e) => setAppAmount(e.target.value)}
              required
            />
          </div>
          <div className="form-group" style={{ margin: 0, flex: '1 1 150px', minWidth: 130 }}>
            <label className="form-label" htmlFor="loan-duration">Repayment duration</label>
            <select
              id="loan-duration"
              className="form-input"
              value={appDuration}
              onChange={(e) => setAppDuration(Number(e.target.value))}
            >
              {LOAN_DURATIONS.map((months) => (
                <option key={months} value={months}>{months} months</option>
              ))}
            </select>
          </div>
          <div className="form-group" style={{ margin: 0, flex: '2 1 220px', minWidth: 180 }}>
            <label className="form-label" htmlFor="loan-purpose">Purpose (optional)</label>
            <input
              id="loan-purpose"
              className="form-input"
              type="text"
              placeholder="e.g. School fees"
              maxLength={300}
              value={appPurpose}
              onChange={(e) => setAppPurpose(e.target.value)}
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={submittingApp}>
            {submittingApp ? 'Submitting…' : 'Submit application'}
          </button>
        </form>
      </div>

      {applications.length > 0 && (
        <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 14 }}>
          <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
            <div className="card-title" style={{ marginBottom: 0 }}>My loan applications</div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date applied</th>
                  <th style={{ textAlign: 'right' }}>Amount</th>
                  <th>Duration</th>
                  <th>Purpose</th>
                  <th>Status</th>
                  <th>Disbursed</th>
                </tr>
              </thead>
              <tbody>
                {applications.map((app) => {
                  const st = applicationStatus(app);
                  return (
                    <tr key={app.id}>
                      <td style={{ fontSize: 12 }}>{fmtDate(app.created_at)}</td>
                      <td className="td-mono" style={{ textAlign: 'right' }}>{fmtNGN(app.amount)}</td>
                      <td>{app.duration_months} months</td>
                      <td style={{ fontSize: 12, color: 'var(--muted)' }}>{app.purpose || '—'}</td>
                      <td><span className={`badge ${st.className}`}>{st.label}</span></td>
                      <td style={{ fontSize: 12 }}>
                        {app.disbursed_month
                          ? `${MONTH_NAMES[app.disbursed_month - 1]} ${app.disbursed_year}`
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Bank details */}
      <div className="card" style={{ marginTop: 24, maxWidth: 520 }}>
        <div className="card-title" style={{ marginBottom: 4 }}>Bank details</div>
        <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14 }}>
          {profile?.bank && profile?.account_number
            ? <>Current: <strong>{profile.bank}</strong> · <span className="td-mono">{profile.account_number}</span></>
            : 'No bank details saved yet.'}
        </div>
        <form onSubmit={saveBankDetails}>
          <div className="form-group">
            <label className="form-label" htmlFor="bank-full-name">Full name</label>
            <input
              id="bank-full-name"
              className="form-input"
              type="text"
              placeholder="Enter your full name as registered"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              autoComplete="name"
              required
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="bank-name">Bank</label>
            <input
              id="bank-name"
              className="form-input"
              type="text"
              placeholder="e.g. Guaranty Trust Bank"
              value={bank}
              onChange={(e) => setBank(e.target.value)}
              autoComplete="organization"
              required
            />
          </div>
          <div className="form-group" style={{ marginBottom: 16 }}>
            <label className="form-label" htmlFor="bank-account">Account number</label>
            <input
              id="bank-account"
              className="form-input td-mono"
              type="text"
              inputMode="numeric"
              pattern="[0-9]{10}"
              maxLength={10}
              placeholder="10-digit account number"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
              autoComplete="off"
              required
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={savingBank}>
            {savingBank ? 'Saving…' : 'Save bank details'}
          </button>
        </form>
      </div>
    </Layout>
  );
}
