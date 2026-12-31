const express = require('express');
const authenticate = require('../middleware/auth');
const {
  getMyProfile, getMyMonthlyReport, downloadMyStatementPdf, changeMyPassword,
  updateMyBankDetails, createLoanApplication, getMyLoanApplications,
} = require('../controllers/portal');

const router = express.Router();

router.use(authenticate);

router.get('/me', getMyProfile);
router.get('/monthly', getMyMonthlyReport);
router.get('/statement.pdf', downloadMyStatementPdf);
router.post('/change-password', changeMyPassword);
router.put('/bank-details', updateMyBankDetails);
router.get('/loan-applications', getMyLoanApplications);
router.post('/loan-applications', createLoanApplication);

module.exports = router;
