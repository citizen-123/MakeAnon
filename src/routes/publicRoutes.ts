import { Router } from 'express';
import {
  createPublicAlias,
  getAliasByToken,
  updateAliasByToken,
  deleteAliasByToken,
  blockSender,
  unblockSender,
} from '../controllers/aliasController';
import {
  verifyAliasEmail,
  resendVerification,
  resendManagementLink,
} from '../controllers/verifyController';
import { listDomains } from '../controllers/domainController';
import { lazyLimiter } from '../middleware/rateLimiter';

const router = Router();

const aliasCreationLimiter = lazyLimiter('rl:alias:create:', {
  windowMs: 60 * 60 * 1000,
  limit: parseInt(process.env.ALIAS_CREATION_LIMIT_PER_IP_PER_HOUR || '20', 10),
});

const managementLimiter = lazyLimiter('rl:mgmt:', {
  windowMs: 15 * 60 * 1000,
  limit: 20,
});

// ============================================================================
// Public Alias Creation
// ============================================================================

// Create a new alias (no auth required)
router.post('/alias', aliasCreationLimiter, createPublicAlias);

// ============================================================================
// Verification
// ============================================================================

// Verify email address
router.get('/verify/:token', verifyAliasEmail);

// Resend verification email
router.post('/verify/resend', managementLimiter, resendVerification);

// Request management link
router.post('/management-link', managementLimiter, resendManagementLink);

// ============================================================================
// Alias Management via Token
// ============================================================================

// Get alias by management token
router.get('/manage/:token', managementLimiter, getAliasByToken);

// Update alias via token
router.put('/manage/:token', managementLimiter, updateAliasByToken);
router.patch('/manage/:token', managementLimiter, updateAliasByToken);

// Delete alias via token
router.delete('/manage/:token', managementLimiter, deleteAliasByToken);

// Block/unblock senders
router.post('/manage/:token/block', managementLimiter, blockSender);
router.delete('/manage/:token/block/:senderId', managementLimiter, unblockSender);

// ============================================================================
// Domains (Public List)
// ============================================================================

// List available domains
router.get('/domains', listDomains);

export default router;
