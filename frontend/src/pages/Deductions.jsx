import { useEffect, useRef, useState, useCallback } from 'react';
import { Link }   from 'react-router-dom';
import Layout     from '../components/Layout';
import Modal      from '../components/Modal';
import Pagination from '../components/Pagination';
import api        from '../api';
import { fmtNGN } from '../utils/format';
import { useToast } from '../context/ToastContext';
import { useAuth } from '../context/AuthContext';

const PAGE_SIZE = 25;

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

const normalizeReconKey = (value) => String(value ?? '').trim().toLowerCase();

// Keys that represent actual salary deductions (NOT balance/BF/CF tracking columns)
// TOTAL DEDUCTION = sum of these only
const DEDUCTION_KEYS = new Set([
  'savings',
  'savings_bank',
  'loan_repayment',
  'loan_repayment_bank',
  'loan_interest',
  'commodity_repayment',
  'membership_loan_form',
  'other_charges',
]);

// Lines paid directly to the bank, outside payroll. They are real deductions
// from the loan/savings balance, but payroll never collects them, so they must
// not count against the payroll reconciliation as outstanding.
const BANK_PAID_KEYS = new Set(['savings_bank', 'loan_repayment_bank']);
const PAYROLL_DEDUCTION_KEYS = new Set(
  Array.from(DEDUCTION_KEYS).filter((k) => !BANK_PAID_KEYS.has(k))
);

const NON_CURRENCY_KEYS = new Set([
  'ln_duration_left',
  'com_gad_duration_left',
  'loan_status',
  'comm_gad_status',
]);

// ── Upload CSV modal ──────────────────────────────────────────────────────────
function UploadModal({ month, year, onDone, onClose }) {
  const toast    = useToast();
  const fileRef  = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [selMonth, setSelMonth]   = useState(month);
  const [selYear,  setSelYear]    = useState(year);

  const handleUpload = async (e) => {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('month', selMonth);
      form.append('year',  selYear);
      const r = await api.post('/deductions/upload', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      
      // Show success message with upload details
      const msg = r.data.message || `Uploaded successfully`;
      console.log('Upload response:', r.data);
      toast(msg);
      
      // Close modal and reload data
      onClose();
      onDone(selMonth, selYear);
    } catch (err) {
      const errorMsg = err.response?.data?.error || err.message || 'Upload failed';
      console.error('Upload error:', err.response?.data || err);
      toast(errorMsg, 'error');
    } finally {
      setUploading(false);
    }
  };

  return (
    <Modal title="Upload Monthly CSV" onClose={onClose} width={440}>
      <div className="info-box" style={{ marginBottom: 18, fontSize: 12 }}>
        Upload the monthly transaction CSV. All financial columns will be imported and
        auto-registered. Members are matched by <strong>L/No</strong> or Staff No.
      </div>
      <form onSubmit={handleUpload}>
        <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
          <div className="form-group" style={{ margin: 0, flex: 1 }}>
            <label className="form-label">Month</label>
            <select className="form-input" value={selMonth} onChange={(e) => setSelMonth(Number(e.target.value))}>
              {MONTHS.map((mn, i) => <option key={i} value={i + 1}>{mn}</option>)}
            </select>
          </div>
          <div className="form-group" style={{ margin: 0, flex: 0.7 }}>
            <label className="form-label">Year</label>
            <input className="form-input" type="number" min="2000" max="2100"
              value={selYear} onChange={(e) => setSelYear(Number(e.target.value))} />
          </div>
        </div>
        <div className="form-group" style={{ marginBottom: 16 }}>
          <label className="form-label">CSV File</label>
          <input ref={fileRef} className="form-input" type="file" accept=".csv,.xlsx,.xls" required />
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="submit" className="btn btn-primary" disabled={uploading}>
            {uploading ? 'Uploading…' : 'Upload'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}

// ── Reconciliation Upload modal ──────────────────────────────────────────────────────────
function ReconciliationUploadModal({ month, year, onDone, onClose }) {
  const toast    = useToast();
  const fileRef  = useRef(null);
  const [uploading, setUploading] = useState(false);

  const handleUpload = async (e) => {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('month', month);
      form.append('year', year);
      const r = await api.post('/deductions/reconciliation-upload', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      toast(r.data.message || 'Reconciliation upload complete');
      onDone();
    } catch (err) {
      toast(err.response?.data?.error || 'Reconciliation upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  return (
    <Modal title="Upload Reconciliation CSV" onClose={onClose} width={440}>
      <div className="info-box" style={{ marginBottom: 18, fontSize: 12 }}>
        Upload the CSV returned from payroll with actual amounts deducted. 
        This should have the same format: <strong>Staff No, Member Name, Total Amount</strong>.
        The system will compare and highlight members with outstanding balances.
      </div>
      <form onSubmit={handleUpload}>
        <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14 }}>
          {MONTHS[month - 1]} {year}
        </div>
        <div className="form-group" style={{ marginBottom: 16 }}>
          <label className="form-label">Reconciliation CSV File</label>
          <input ref={fileRef} className="form-input" type="file" accept=".csv" required />
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="submit" className="btn btn-primary" disabled={uploading}>
            {uploading ? 'Uploading…' : 'Upload & Reconcile'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  );
}

// ── Narration edit modal ──────────────────────────────────────────────────────
function NarrationModal({ member, month, year, onSave, onClose }) {
  const toast = useToast();
  const [narration, setNarration] = useState(member.narration || '');
  const [saving, setSaving]       = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.post('/deductions', { member_id: member.id, month, year, narration });
      onSave(member.id, narration);
      toast('Note saved');
      onClose();
    } catch (err) {
      toast(err.response?.data?.error || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`Note — ${member.full_name}`} onClose={onClose} width={400}>
      <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14 }}>
        {MONTHS[month - 1]} {year} &nbsp;·&nbsp; {member.ledger_no}
      </div>
      <div className="form-group">
        <label className="form-label">Narration / Notes</label>
        <textarea
          className="form-input"
          rows={3}
          value={narration}
          onChange={(e) => setNarration(e.target.value)}
          placeholder="e.g. Form fee paid, levy waived…"
          style={{ resize: 'vertical' }}
          autoFocus
        />
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
        <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

// Editable keys admins can change for a generated month (B/F values are read-only — they come from prev C/F)
const EDITABLE_FIELDS = [
  { key: 'savings',              label: 'SAVINGS' },
  { key: 'savings_bank',         label: 'SAVINGS (BANK)' },
  { key: 'loan_repayment',       label: 'LOAN REPAYMENT' },
  { key: 'loan_repayment_bank',  label: 'LOAN REPAYMENT (BANK)' },
  { key: 'loan_interest',        label: 'LN INTEREST' },
  { key: 'commodity_repayment',  label: 'COMMODITY REPAYMENT' },
  { key: 'membership_loan_form', label: 'MEMBERSHIP/LOAN FORM' },
  { key: 'other_charges',        label: 'OTHER CHARGES' },
];

// ── Edit month entry modal ────────────────────────────────────────────────────
function EditEntryModal({ member, month, year, onSave, onClose }) {
  const toast = useToast();
  const [values, setValues] = useState(() => {
    const init = {};
    for (const f of EDITABLE_FIELDS) init[f.key] = member[f.key] != null ? String(member[f.key]) : '0';
    return init;
  });
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      const changes = {};
      for (const f of EDITABLE_FIELDS) changes[f.key] = parseFloat(values[f.key]) || 0;
      const r = await api.patch('/deductions/entry', { member_id: member.id, month, year, changes });
      toast('Entry updated');
      onSave(member.id, r.data.data);
      onClose();
    } catch (err) {
      toast(err.response?.data?.error || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  // Calculate total deduction in real time
  const totalDeduction = Array.from(DEDUCTION_KEYS).reduce((sum, key) => {
    return sum + (parseFloat(values[key]) || 0);
  }, 0);

  return (
    <Modal title={`Edit Entry — ${member.full_name}`} onClose={onClose} width={520}>
      <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 14 }}>
        {MONTHS[month - 1]} {year} &nbsp;·&nbsp; {member.ledger_no}
        <span style={{ marginLeft: 8, color: 'var(--faint)' }}>B/F values and C/F totals are auto-calculated</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 16px', marginBottom: 16 }}>
        {EDITABLE_FIELDS.map((f) => (
          <div className="form-group" key={f.key} style={{ margin: 0 }}>
            <label className="form-label" style={{ fontSize: 11 }}>{f.label}</label>
            <input
              className="form-input"
              type="number"
              min="0"
              step="0.01"
              value={values[f.key]}
              onChange={(e) => setValues((p) => ({ ...p, [f.key]: e.target.value }))}
            />
          </div>
        ))}
      </div>
      <div style={{ fontWeight: 600, color: '#b08a00', marginBottom: 10, fontSize: 15, textAlign: 'right' }}>
        Total Deduction: {fmtNGN(totalDeduction)}
      </div>
      <div style={{ fontSize: 11, color: 'var(--faint)', marginBottom: 12, padding: '8px 10px', background: 'rgba(200,168,75,.06)', borderRadius: 4, border: '1px solid rgba(200,168,75,.15)' }}>
        Saving will recalculate Net Saving C/F, Loan Ledger Bal, Loan Interest C/F, and Commodity C/F automatically.
      </div>
      <div style={{ display: 'flex', gap: 10 }}>
        <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
          {saving ? 'Saving…' : 'Save & Recalculate'}
        </button>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
      </div>
    </Modal>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────
export default function Deductions() {
  const toast = useToast();
  const { admin } = useAuth();
  const isPayroll = admin?.role === 'payroll';
  const now   = new Date();
  const [month, setMonth]   = useState(now.getMonth() + 1);
  const [year,  setYear]    = useState(now.getFullYear());

  const [columns,  setColumns]  = useState([]);
  const [members,  setMembers]  = useState([]);
  const [hasData,  setHasData]  = useState(false);
  const [loading,  setLoading]  = useState(true);
  const [search,   setSearch]   = useState('');
  const [editing,  setEditing]  = useState(null);       // narration editing
  const [editingEntry, setEditingEntry] = useState(null); // full entry editing
  const [uploading,  setUploading]  = useState(false);
  const [uploadingReconciliation, setUploadingReconciliation] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [loanNotices, setLoanNotices] = useState(null);
  const [page,       setPage]       = useState(1);
  const [reconciliationData, setReconciliationData] = useState(null); // payroll deduction amounts
  const [showOnlyDiscrepancies, setShowOnlyDiscrepancies] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get('/deductions', { params: { month, year } });
      setColumns(r.data.columns);  // Use columns from deductions endpoint (trans_columns)
      setMembers(r.data.members);
      setHasData(r.data.hasData);
      
      // Load reconciliation data if it exists
      try {
        const reconcileR = await api.get('/deductions/reconciliation', { params: { month, year } });
        const raw = reconcileR.data.reconciliation || null;
        if (!raw || typeof raw !== 'object') {
          setReconciliationData(null);
        } else {
          const normalized = {};
          for (const [k, v] of Object.entries(raw)) {
            const key = normalizeReconKey(k);
            if (!key) continue;
            normalized[key] = parseFloat(v) || 0;
          }
          setReconciliationData(normalized);
        }
      } catch (err) {
        // No reconciliation data exists yet, that's fine
        setReconciliationData(null);
      }
    } catch (err) {
      toast(err.response?.data?.error || 'Error loading deductions', 'error');
    } finally {
      setLoading(false);
    }
  }, [month, year]);

  useEffect(() => { fetchData(); setPage(1); }, [fetchData]);

  const handleUploadDone = (m, y) => {
    setUploading(false);
    setMonth(m);
    setYear(y);
    fetchData();
  };

  const handleReconciliationUploadDone = () => {
    setUploadingReconciliation(false);
    fetchData();
  };

  const handleSavedNarration = (memberId, narration) => {
    setMembers((prev) => prev.map((m) => m.id === memberId ? { ...m, narration } : m));
  };

  const handleSavedEntry = (memberId, newData) => {
    setMembers((prev) => prev.map((m) => m.id === memberId ? { ...m, ...newData } : m));
  };

  // Generate next month from a given source month
  const handleGenerateFrom = async (fromM, fromY) => {
    setGenerating(true);
    try {
      const r = await api.post('/deductions/generate-next-month', { fromMonth: fromM, fromYear: fromY });
      toast(r.data.message);
      setLoanNotices(r.data.loanNotices
        ? { ...r.data.loanNotices, month: r.data.month, year: r.data.year }
        : null);
      // Navigate to the generated month
      setMonth(r.data.month);
      setYear(r.data.year);
    } catch (err) {
      toast(err.response?.data?.error || 'Generation failed', 'error');
    } finally {
      setGenerating(false);
    }
  };

  // Prev / next month helpers
  const prevMonth = month === 1  ? 12       : month - 1;
  const prevYear  = month === 1  ? year - 1 : year;
  const nextMonth = month === 12 ? 1        : month + 1;
  const nextYear  = month === 12 ? year + 1 : year;

  // Remove total_deduction and duplicate info columns from display columns
  const INFO_KEYS = new Set(['ledger_no', 'full_name', 'staff_no', 'gifmis_no']);
  const displayColumns = columns.filter((c) => c.key !== 'total_deduction' && !INFO_KEYS.has(c.key));

  function rowTotal(m) {
    // Always compute total deduction from actual deduction keys, ignore CSV total_deduction column
    return displayColumns.reduce((s, c) => {
      if (!DEDUCTION_KEYS.has(c.key)) return s;
      return s + (parseFloat(m[c.key]) || 0);
    }, 0);
  }

  // Payroll-collectable part of the deduction: everything except bank-paid lines.
  function rowPayrollTotal(m) {
    return displayColumns.reduce((s, c) => {
      if (!PAYROLL_DEDUCTION_KEYS.has(c.key)) return s;
      return s + (parseFloat(m[c.key]) || 0);
    }, 0);
  }

  // ── Filter ────────────────────────────────────────────────────────────────
  const filtered = members.filter((m) => {
    if (!search && !showOnlyDiscrepancies) return true;
    
    // Search filter
    let matchesSearch = true;
    if (search) {
      const q = search.toLowerCase();
      matchesSearch = (
        m.full_name?.toLowerCase().includes(q) ||
        m.ledger_no?.toLowerCase().includes(q) ||
        m.staff_no?.toLowerCase().includes(q)
      );
    }
    
    // Discrepancy filter
    let hasDiscrepancy = true;
    if (showOnlyDiscrepancies && reconciliationData) {
      const expectedTotal = rowPayrollTotal(m);
      const staffKey = normalizeReconKey(m.staff_no);
      const actualDeducted = (staffKey && reconciliationData[staffKey] !== undefined)
        ? reconciliationData[staffKey]
        : 0;
      const difference = expectedTotal - actualDeducted;
      hasDiscrepancy = difference > 0.01;
    }
    
    return matchesSearch && (!showOnlyDiscrepancies || hasDiscrepancy);
  });
  // Reset to page 1 when search changes (effect)
  useEffect(() => { setPage(1); }, [search]);

  // ── Column totals (over all filtered, not just page) ──────────────────────
  const tot = (key) => filtered.reduce((s, m) => s + (parseFloat(m[key]) || 0), 0);

  // ── Pagination slice ──────────────────────────────────────────────────────
  const pageStart = (page - 1) * PAGE_SIZE;
  const paginated = filtered.slice(pageStart, pageStart + PAGE_SIZE);

  // ── Reconciliation helpers ────────────────────────────────────────────────
  const getActualDeducted = (member) => {
    if (!reconciliationData) return null;
    const staffKey = normalizeReconKey(member.staff_no);
    if (!staffKey) return 0;
    if (reconciliationData[staffKey] === undefined) return 0;
    return reconciliationData[staffKey];
  };

  const getDiscrepancy = (member) => {
    const actualDeducted = getActualDeducted(member);
    if (actualDeducted === null) return null;
    // Bank-paid lines never go through payroll, so only payroll deductions
    // are reconciled against the payroll file.
    return rowPayrollTotal(member) - actualDeducted;
  };

  const hasDiscrepancy = (member) => {
    const discrepancy = getDiscrepancy(member);
    return discrepancy !== null && discrepancy > 0.01;
  };

  const formatByKey = (key, value) => {
    const v = parseFloat(value);
    if (v === null || v === undefined || isNaN(v)) return <span style={{ color: 'var(--faint)' }}>—</span>;
    if (NON_CURRENCY_KEYS.has(key)) {
      const asText = Number.isInteger(v) ? String(v) : v.toFixed(2);
      return v === 0 ? <span style={{ color: 'var(--faint)' }}>{asText}</span> : asText;
    }
    return v === 0 ? <span style={{ color: 'var(--faint)' }}>0.00</span> : fmtNGN(v);
  };

  // ── CSV export (detailed) ────────────────────────────────────────────────────────────
  const exportCSV = () => {
    const headers = ['S/N', 'MONTH', 'L/No', 'NAME', 'STAFF No',
      ...displayColumns.map((c) => c.label.toUpperCase()), 'NARRATION', 'TOTAL DEDUCTION'];
    const monthLabel = `${MONTHS[month - 1].toUpperCase()}, ${year}`;
    const body = filtered.map((m, i) => [
      i + 1,
      `"${monthLabel}"`,
      m.ledger_no,
      `"${m.full_name}"`,
      m.staff_no || '',
      ...displayColumns.map((c) => {
        const v = parseFloat(m[c.key]);
        return isNaN(v) ? '0.00' : v.toFixed(2);
      }),
      `"${m.narration || ''}"`,
      rowTotal(m).toFixed(2),
    ]);
    // Totals row
    body.push(['', '', '', 'TOTAL', '',
      ...displayColumns.map((c) => tot(c.key).toFixed(2)),
      '',
      filtered.reduce((s, m) => s + rowTotal(m), 0).toFixed(2),
    ]);
    const csv = [headers, ...body].map((r) => r.join(',')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `deductions_${MONTHS[month - 1].toLowerCase()}_${year}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // ── Reconciliation CSV export (3 columns only) ────────────────────────────────────
  const exportReconciliationCSV = () => {
    const headers = ['Staff No', 'Member Name', 'Total Amount'];
    const body = members.map((m) => [
      m.staff_no || '',
      `"${m.full_name}"`,
      rowPayrollTotal(m).toFixed(2),
    ]);
    
    const csv = [headers, ...body].map((r) => r.join(',')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `reconciliation_${MONTHS[month - 1].toLowerCase()}_${year}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <Layout title="Monthly Deductions">
      <div className="page-header">
        <div>
          <div className="page-eyebrow">Reports</div>
          <div className="page-title">Monthly Deductions</div>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            className="form-input"
            style={{ width: 140 }}
            value={month}
            onChange={(e) => setMonth(Number(e.target.value))}
          >
            {MONTHS.map((mn, i) => <option key={i} value={i + 1}>{mn}</option>)}
          </select>
          <input
            className="form-input"
            type="number"
            style={{ width: 90 }}
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            min="2000" max="2100"
          />
          {!isPayroll && <button className="btn btn-primary" onClick={() => setUploading(true)}>
            Upload CSV
          </button>}
          {!isPayroll && hasData && (
            <button
              className="btn btn-secondary"
              onClick={() => handleGenerateFrom(month, year)}
              disabled={generating}
              title={`Auto-calculate ${MONTHS[nextMonth - 1]} ${nextYear} from this month`}
            >
              {generating ? 'Generating…' : `Generate ${MONTHS[nextMonth - 1]} ${nextYear}`}
            </button>
          )}
          {!isPayroll && <button className="btn btn-secondary" onClick={exportCSV} disabled={loading || !hasData}>
            Export Detailed CSV
          </button>}
          <button className="btn btn-primary" onClick={exportReconciliationCSV} disabled={loading || !hasData}>
            Export Payroll CSV
          </button>
          {hasData && (
            <button className="btn btn-secondary" onClick={() => setUploadingReconciliation(true)}>
              Upload Reconciliation
            </button>
          )}
        </div>
      </div>

      {loanNotices && loanNotices.month === month && loanNotices.year === year &&
        (loanNotices.lastRepayment.length > 0 || loanNotices.alreadyCleared.length > 0) && (
        <div className="card" style={{ padding: '16px 18px', marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 600 }}>Loan check for {MONTHS[month - 1]} {year}</div>
              <div style={{ color: 'var(--muted)', fontSize: 12, marginTop: 3 }}>
                Loan deductions are capped at what is still owed. Savings and every other line carry forward unchanged.
                {' '}{loanNotices.lastRepayment.length} loan{loanNotices.lastRepayment.length === 1 ? '' : 's'} finishing this month,
                {' '}{loanNotices.alreadyCleared.length} already cleared.
              </div>
            </div>
            <button className="btn btn-secondary" onClick={() => setLoanNotices(null)}>Dismiss</button>
          </div>

          {loanNotices.lastRepayment.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--muted)' }}>
                Last repayment this month
              </div>
              <div style={{ marginTop: 6, borderTop: '1px solid var(--border)' }}>
                {loanNotices.lastRepayment.map((m) => (
                  <div key={'lr-' + m.member_id} style={{
                    display: 'flex', justifyContent: 'space-between', gap: 12,
                    padding: '7px 0', borderBottom: '1px solid var(--border)',
                    fontSize: 13, flexWrap: 'wrap',
                  }}>
                    <span><strong>{m.ledger_no}</strong> {m.full_name}</span>
                    <span style={{ color: 'var(--muted)' }}>
                      principal {fmtNGN(m.principal_deducted)} of {fmtNGN(m.principal_owed)}
                      {' · '}interest {fmtNGN(m.interest_deducted)} of {fmtNGN(m.interest_owed)}
                      {(m.principal_trimmed + m.interest_trimmed) > 0.005 && (
                        <span style={{ marginLeft: 8, fontWeight: 600, color: 'var(--warning, #b45309)' }}>
                          trimmed {fmtNGN(m.principal_trimmed + m.interest_trimmed)}
                        </span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {loanNotices.alreadyCleared.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--muted)' }}>
                Already cleared, loan deduction stopped
              </div>
              <div style={{ marginTop: 6, borderTop: '1px solid var(--border)' }}>
                {loanNotices.alreadyCleared.map((m) => (
                  <div key={'ac-' + m.member_id} style={{
                    display: 'flex', justifyContent: 'space-between', gap: 12,
                    padding: '7px 0', borderBottom: '1px solid var(--border)',
                    fontSize: 13, flexWrap: 'wrap',
                  }}>
                    <span><strong>{m.ledger_no}</strong> {m.full_name}</span>
                    <span style={{ color: 'var(--muted)' }}>
                      would have deducted {fmtNGN(m.stopped_principal + m.stopped_interest)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {isPayroll && !loading && (
        <div style={{
          padding: '16px 18px',
          borderBottom: '1px solid var(--border)',
          color: 'var(--muted)',
          fontSize: 13,
        }}>
          {hasData ? (
            <>
              <strong style={{ color: 'var(--text)' }}>Payroll data ready</strong>
              <span style={{ marginLeft: 10 }}>{members.length} member records for {MONTHS[month - 1]} {year}.</span>
              <div style={{ marginTop: 8 }}>
                {reconciliationData
                  ? `Reconciliation uploaded: ${Object.keys(reconciliationData).length} payroll records processed.`
                  : 'No reconciliation has been uploaded for this period yet.'}
              </div>
            </>
          ) : (
            <>
              <strong style={{ color: 'var(--text)' }}>No payroll data for {MONTHS[month - 1]} {year}.</strong>
              <div style={{ marginTop: 8 }}>An administrator needs to upload the monthly deductions file before payroll can be exported or reconciled.</div>
            </>
          )}
        </div>
      )}

      {isPayroll && hasData && (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{
            padding: '12px 18px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}>
            <input
              className="form-input"
              placeholder="Search name, ledger no, staff no…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ maxWidth: 280 }}
            />
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>
              {filtered.length} member{filtered.length !== 1 ? 's' : ''}
            </span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Ledger No</th>
                  <th>Member</th>
                  <th>Staff No</th>
                  <th style={{ textAlign: 'right' }}>Expected Deduction</th>
                  <th style={{ textAlign: 'right' }}>Actual Deducted</th>
                  <th style={{ textAlign: 'right' }}>Difference</th>
                </tr>
              </thead>
              <tbody>
                {paginated.map((member) => {
                  const expected = rowTotal(member);
                  const actual = getActualDeducted(member);
                  const difference = actual === null ? null : expected - actual;
                  return (
                    <tr key={member.id}>
                      <td className="td-mono td-gold">{member.ledger_no || '—'}</td>
                      <td>{member.full_name}</td>
                      <td className="td-muted td-mono">{member.staff_no || '—'}</td>
                      <td style={{ textAlign: 'right', fontFamily: 'var(--mono)' }}>{fmtNGN(expected)}</td>
                      <td style={{ textAlign: 'right', fontFamily: 'var(--mono)' }}>
                        {actual === null ? '—' : fmtNGN(actual)}
                      </td>
                      <td style={{
                        textAlign: 'right',
                        fontFamily: 'var(--mono)',
                        color: difference === null ? 'var(--muted)' : difference > 0.01 ? 'var(--error)' : 'var(--success)',
                      }}>
                        {difference === null ? '—' : fmtNGN(difference)}
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr><td colSpan="6" style={{ textAlign: 'center', padding: 36, color: 'var(--muted)' }}>No members match your search.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onChange={(nextPage) => { setPage(nextPage); window.scrollTo(0, 0); }} />
        </div>
      )}

      {!isPayroll && <>
      {/* Month banner and Totals */}
      <div style={{
        background: 'rgba(200,168,75,.06)', border: '1px solid rgba(200,168,75,.2)',
        borderRadius: 4, padding: '10px 18px', marginBottom: 14,
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px'
      }}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--gold)', letterSpacing: 1 }}>
          {MONTHS[month - 1].toUpperCase()} {year}
        </div>
        <div style={{ display: 'flex', gap: 24, fontSize: 13, fontWeight: 600 }}>
          <div>
            Total Deducted: <span style={{ fontFamily: 'var(--mono)', color: 'var(--gold)' }}>
              {fmtNGN(members.reduce((s, m) => s + rowTotal(m), 0))}
            </span>
          </div>
          {reconciliationData && (
            <div>
              Actual Deducted: <span style={{ fontFamily: 'var(--mono)', color: 'var(--success)' }}>
                {fmtNGN(members.reduce((s, m) => s + (getActualDeducted(m) || 0), 0))}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Reconciliation status banner */}
      {reconciliationData && (
        <div style={{
          background: 'rgba(34, 197, 94, 0.06)', border: '1px solid rgba(34, 197, 94, 0.2)',
          borderRadius: 4, padding: '10px 18px', marginBottom: 14,
          fontSize: 12, color: 'var(--success)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>✓ Reconciliation data uploaded</span>
            <span style={{ color: 'var(--muted)' }}>•</span>
            <span style={{ color: 'var(--muted)' }}>
              {Object.keys(reconciliationData).length} members processed by payroll
            </span>
          </div>
        </div>
      )}

      <div className="card" style={{ padding: 0 }}>
        {!loading && hasData && (
          <div style={{
            padding: '12px 18px', borderBottom: '1px solid var(--border)',
            display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap',
          }}>
            <input
              className="form-input"
              placeholder="Search name, ledger no, staff no…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ maxWidth: 280 }}
            />
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>
              {filtered.length} member{filtered.length !== 1 ? 's' : ''}
            </span>
            {reconciliationData && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={showOnlyDiscrepancies}
                  onChange={(e) => setShowOnlyDiscrepancies(e.target.checked)}
                />
                Show only discrepancies
              </label>
            )}
            {filtered.length !== members.length && (
              <button className="btn btn-ghost btn-sm" onClick={() => setSearch('')} style={{ fontSize: 11 }}>Clear</button>
            )}
          </div>
        )}

        <div style={{ overflowX: 'auto', overflowY: 'auto', maxHeight: 'calc(100vh - 300px)' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ minWidth: 36 }}>#</th>
                <th style={{ minWidth: 110 }}>L/No</th>
                <th style={{ minWidth: 210 }}>Name</th>
                <th style={{ minWidth: 100 }}>Staff No</th>
                {displayColumns.map((c) => (
                  <th key={c.key} style={{ minWidth: 130, textAlign: 'right' }}>{c.label}</th>
                ))}
                <th style={{ minWidth: 180 }}>Narration</th>
                <th style={{ minWidth: 140, textAlign: 'right' }}>TOTAL DEDUCTION</th>
                {reconciliationData && (
                  <>
                    <th style={{ minWidth: 120, textAlign: 'right' }}>ACTUAL DEDUCTED</th>
                    <th style={{ minWidth: 120, textAlign: 'right' }} title="Payroll expected minus actual deducted. Bank-paid lines are excluded because they never go through payroll.">OUTSTANDING</th>
                  </>
                )}
                <th style={{ minWidth: 60 }}></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={displayColumns.length + 6} style={{ textAlign: 'center', padding: 50, color: 'var(--muted)' }}>
                    Loading…
                  </td>
                </tr>
              ) : !hasData ? (
                <tr>
                  <td colSpan={displayColumns.length + 6} style={{ textAlign: 'center', padding: 60 }}>
                    <div style={{ color: 'var(--muted)', marginBottom: 16, fontSize: 14 }}>
                      No data for {MONTHS[month - 1]} {year}.
                    </div>
                    <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
                      <button className="btn btn-primary" onClick={() => setUploading(true)}>
                        Upload Opening CSV
                      </button>
                      <button
                        className="btn btn-secondary"
                        onClick={() => handleGenerateFrom(prevMonth, prevYear)}
                        disabled={generating}
                        title={`Auto-calculate from ${MONTHS[prevMonth - 1]} ${prevYear}`}
                      >
                        {generating ? 'Generating…' : `Generate from ${MONTHS[prevMonth - 1]} ${prevYear}`}
                      </button>
                    </div>
                    <div style={{ marginTop: 12, fontSize: 11, color: 'var(--faint)' }}>
                      Upload a CSV to set opening balances, or auto-generate from the previous month.
                    </div>
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={displayColumns.length + 6} style={{ textAlign: 'center', padding: 50, color: 'var(--muted)' }}>
                    No members match your search.
                  </td>
                </tr>
              ) : (
                paginated.map((m, i) => (
                  <tr key={m.id}>
                    <td style={{ color: 'var(--muted)', fontSize: 12 }}>{pageStart + i + 1}</td>
                    <td>
                      <Link to={`/ledger/${m.id}`} style={{ color: 'var(--gold)', textDecoration: 'none', fontFamily: 'var(--mono)', fontSize: 12 }}>
                        {m.ledger_no}
                      </Link>
                    </td>
                    <td style={{ fontWeight: 500 }}>{m.full_name}</td>
                    <td style={{ fontFamily: 'var(--mono)', fontSize: 12, color: 'var(--muted)' }}>{m.staff_no || '—'}</td>
                    {displayColumns.map((c) => {
                      return (
                        <td key={c.key} style={{ textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 13 }}>
                          {formatByKey(c.key, m[c.key])}
                        </td>
                      );
                    })}
                    <td
                      style={{ fontSize: 12, color: 'var(--muted)', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' }}
                      title={m.narration || 'Click to add note'}
                      onClick={() => setEditing(m)}
                    >
                      {m.narration || <span style={{ color: 'var(--faint)' }}>—</span>}
                    </td>
                    <td style={{ textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 13, fontWeight: 600, color: 'var(--gold)' }}>
                      {(() => {
                        const t = rowTotal(m);
                        return t > 0 ? fmtNGN(t) : <span style={{ color: 'var(--faint)' }}>—</span>;
                      })()}
                    </td>
                    {reconciliationData && (
                      <>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 13 }}>
                          {(() => {
                            const actual = getActualDeducted(m);
                            return actual > 0 ? fmtNGN(actual) : <span style={{ color: 'var(--faint)' }}>—</span>;
                          })()}
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 13 }}>
                          {(() => {
                            const diff = getDiscrepancy(m);
                            if (diff === null) return <span style={{ color: 'var(--faint)' }}>—</span>;
                            const color = diff > 0.01 ? 'var(--error)' : 'var(--success)';
                            return <span style={{ color }}>{diff > 0 ? '+' : ''}{fmtNGN(diff)}</span>;
                          })()}
                        </td>
                      </>
                    )}
                    <td style={{ textAlign: 'center' }}>
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ fontSize: 11, padding: '2px 8px' }}
                        title="Edit this member's entry"
                        onClick={() => setEditingEntry(m)}
                      >Edit</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>

            {!loading && hasData && filtered.length > 0 && (
              <tfoot>
                <tr style={{ fontWeight: 700, borderTop: '2px solid var(--border)' }}>
                  <td colSpan={4} style={{ textAlign: 'right', fontSize: 11, letterSpacing: 1 }}>TOTALS</td>
                  {displayColumns.map((c) => (
                    <td key={c.key} style={{ textAlign: 'right', fontFamily: 'var(--mono)' }}>
                      {NON_CURRENCY_KEYS.has(c.key)
                        ? (Number.isInteger(tot(c.key)) ? String(tot(c.key)) : tot(c.key).toFixed(2))
                        : fmtNGN(tot(c.key))}
                    </td>
                  ))}
                  <td />
                  <td style={{ textAlign: 'right', fontFamily: 'var(--mono)', color: 'var(--gold)', fontWeight: 700 }}>
                    {fmtNGN(filtered.reduce((s, m) => s + rowTotal(m), 0))}
                  </td>
                  {reconciliationData && (
                    <>
                      <td style={{ textAlign: 'right', fontFamily: 'var(--mono)', fontWeight: 700 }}>
                        {fmtNGN(filtered.reduce((s, m) => s + (getActualDeducted(m) || 0), 0))}
                      </td>
                      <td style={{ textAlign: 'right', fontFamily: 'var(--mono)', fontWeight: 700 }}>
                        {(() => {
                          const totalDiff = filtered.reduce((s, m) => s + (getDiscrepancy(m) || 0), 0);
                          const color = totalDiff > 0.01 ? 'var(--error)' : 'var(--success)';
                          return <span style={{ color }}>{totalDiff > 0 ? '+' : ''}{fmtNGN(totalDiff)}</span>;
                        })()}
                      </td>
                    </>
                  )}
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onChange={(p) => { setPage(p); window.scrollTo(0,0); }} />
      </div>
      </>}

      {!isPayroll && uploading && (
        <UploadModal
          month={month}
          year={year}
          onDone={handleUploadDone}
          onClose={() => setUploading(false)}
        />
      )}

      {uploadingReconciliation && (
        <ReconciliationUploadModal
          month={month}
          year={year}
          onDone={handleReconciliationUploadDone}
          onClose={() => setUploadingReconciliation(false)}
        />
      )}

      {editing && (
        <NarrationModal
          member={editing}
          month={month}
          year={year}
          onSave={handleSavedNarration}
          onClose={() => setEditing(null)}
        />
      )}

      {editingEntry && (
        <EditEntryModal
          member={editingEntry}
          month={month}
          year={year}
          onSave={handleSavedEntry}
          onClose={() => setEditingEntry(null)}
        />
      )}
    </Layout>
  );
}
